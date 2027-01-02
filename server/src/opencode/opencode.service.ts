import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { spawn, type ChildProcess } from 'child_process';
import { randomUUID, createHash } from 'crypto';
import { existsSync, readFileSync, statSync } from 'fs';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { HarnessPresetsService } from '../harness/harness-presets.service';
import { buildTitleAgentConfig } from '../harness/session-title-config';
import {
  RO_AGENT_ID,
  buildRoAgentConfig,
  buildRoSessionPermissions,
} from '../harness/ro-agent-config';
import { stripNullChars } from '../common/sanitize';
import {
  HARNESS_INSTRUCTIONS,
  HARNESS_INSTRUCTIONS_FILE_NAME,
  loadProjectHarnessInstructions,
} from './harness-instructions';
import {
  extractOpencodeSessionDirectory,
  isSameSessionDirectory,
} from './opencode-session-location';
import type {
  OpencodeAction,
  OpencodeContextUsage,
  OpencodeEvent,
  OpencodeForm,
  OpencodeFormAnswer,
  OpencodeFormField,
  OpencodePermissionRequest,
  OpencodeRecoveredAnswer,
  OpencodeResult,
  OpencodeRunOptions,
  OpencodeTimelineSegment,
  OpencodeUsage,
} from './opencode.types';

class OpencodeApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly payload?: unknown,
  ) {
    super(message);
    this.name = 'OpencodeApiError';
  }
}

interface OpencodeSseEvent {
  id?: string;
  created?: number;
  type?: string;
  sessionID?: string;
  data?: Record<string, unknown>;
  error?: {
    name?: string;
    message?: string;
  };
}

interface PendingTool {
  name: string;
  input: unknown;
  rawInput?: string;
  metadata?: Record<string, unknown>;
  startedAt: number;
}

interface OpencodeModelRef {
  providerID: string;
  id: string;
  variant?: string;
}

interface ProjectFileState {
  mtimeMs: number;
  size: number;
}

/**
 * Правила безопасного режима: любое действие harness требует подтверждения
 * пользователя. Инструмент вопросов разрешён, чтобы модель могла уточнить
 * причину отказа через UI вопросов.
 */
const SAFE_MODE_PERMISSIONS = [
  { action: '*', resource: '*', effect: 'ask' },
  { action: 'question', resource: '*', effect: 'allow' },
];

const REJECTED_WITHOUT_UI_MESSAGE =
  'This non-interactive run cannot ask the user for permission, so the request was rejected. Continue without this action.';

function parsePermissionRequest(data: Record<string, any>): OpencodePermissionRequest | null {
  const id = typeof data.id === 'string' ? data.id : '';
  const sessionID = typeof data.sessionID === 'string' ? data.sessionID : '';
  if (!id || !sessionID) return null;
  const resources = Array.isArray(data.resources)
    ? data.resources.filter((item: unknown): item is string => typeof item === 'string')
    : [];
  const save = Array.isArray(data.save)
    ? data.save.filter((item: unknown): item is string => typeof item === 'string')
    : undefined;
  const metadata =
    data.metadata && typeof data.metadata === 'object' && !Array.isArray(data.metadata)
      ? (data.metadata as Record<string, unknown>)
      : undefined;
  const rawSource =
    data.source && typeof data.source === 'object' && !Array.isArray(data.source)
      ? (data.source as Record<string, unknown>)
      : null;
  const source = rawSource
    ? {
        ...(typeof rawSource.type === 'string' ? { type: rawSource.type } : {}),
        ...(typeof rawSource.messageID === 'string' ? { messageID: rawSource.messageID } : {}),
        ...(typeof rawSource.id === 'string' ? { id: rawSource.id } : {}),
      }
    : undefined;
  return {
    id,
    sessionID,
    action: typeof data.action === 'string' ? data.action : '',
    resources,
    ...(save && save.length > 0 ? { save } : {}),
    ...(metadata ? { metadata } : {}),
    ...(source && Object.keys(source).length > 0 ? { source } : {}),
    ...(typeof data.message === 'string' && data.message ? { message: data.message } : {}),
  };
}

type ProjectFileManifest = Record<string, ProjectFileState>;

/** Служебные директории, которые не считаем изменениями файлов проекта. */
const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.nuxt',
  'out',
  'coverage',
  '.turbo',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
]);

/**
 * Запуск OpenCode harness в корне открытого проекта пользователя.
 *
 * Контракт и обработка событий перенесены из corp-brain, но рабочая
 * директория процесса — это сам проект (`project.path`), а не изолированная
 * копия `_work`. Служебные файлы OpenCode (конфиг, кэш, временные данные)
 * хранятся вне проекта — в `<DATA_DIR>/opencode`.
 */
@Injectable()
export class OpencodeService {
  private authSynced: Promise<boolean> | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly harnessPresets: HarnessPresetsService,
  ) {}

  private get serviceDir() {
    return path.join(this.harnessPresets.getDataDir(), 'opencode');
  }

  private get systemDir() {
    return path.join(this.serviceDir, '_system');
  }

  private get tempDir() {
    return path.join(this.serviceDir, '_temp');
  }

  /** Файл общих инструкций harness, подключаемый через `instructions` в `opencode.json`. */
  private get harnessInstructionsPath() {
    return path.join(this.systemDir, HARNESS_INSTRUCTIONS_FILE_NAME);
  }

  /**
   * Постоянное хранилище OpenCode (SQLite-база сессий/сообщений, auth, repos).
   * Раньше оно лежало в `_temp/data` — временном каталоге; для надёжности
   * (как в OpenCode TUI) вынесено в постоянный `<DATA_DIR>/opencode/_data`.
   */
  private get persistentDataDir() {
    return path.join(this.serviceDir, '_data');
  }

  /** Однократно переносит данные из старого `_temp/data` в постоянный каталог. */
  private async migrateLegacyDataDir(): Promise<void> {
    const target = this.persistentDataDir;
    const legacy = path.join(this.tempDir, 'data');
    const targetDb = path.join(target, 'opencode', 'opencode.db');
    const legacyDb = path.join(legacy, 'opencode', 'opencode.db');
    if (existsSync(targetDb) || !existsSync(legacyDb)) return;
    try {
      const targetEntries = await fs.readdir(target).catch(() => [] as string[]);
      if (targetEntries.length === 0) {
        await fs.mkdir(target, { recursive: true });
        await fs.cp(legacy, target, { recursive: true });
      } else {
        // Каталог уже есть, но без базы OpenCode — переносим хотя бы её файлы.
        await fs.mkdir(path.dirname(targetDb), { recursive: true });
        for (const suffix of ['', '-wal', '-shm']) {
          const from = `${legacyDb}${suffix}`;
          if (existsSync(from)) {
            await fs.copyFile(from, `${targetDb}${suffix}`);
          }
        }
      }
    } catch {
      // Перенос не критичен для запуска: OpenCode создаст новую базу.
    }
  }

  private readPositiveNumber(key: string, fallback: number): number {
    const raw = this.config.get<string | number>(key);
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }

  private resolveWindowsCmdShim(cmdPath: string): string | null {
    try {
      const content = readFileSync(cmdPath, 'utf8');
      const match = /node_modules[\\/][^"\r\n]+?\.exe/i.exec(content);
      if (!match) return null;
      const exePath = path.join(path.dirname(cmdPath), match[0]);
      return existsSync(exePath) ? exePath : null;
    } catch {
      return null;
    }
  }

  /**
   * Находит исполняемый файл OpenCode. На Windows npm-шим `opencode.cmd`
   * разворачивается в реальный .exe из node_modules, потому что spawn без shell
   * не умеет запускать .cmd-файлы.
   */
  resolveBinary(): string {
    const configured = (this.config.get<string>('OPENCODE_BIN') || 'opencode').trim();
    const candidates: string[] = [];

    if (
      path.isAbsolute(configured) ||
      configured.includes('/') ||
      configured.includes('\\')
    ) {
      candidates.push(configured);
      if (process.platform === 'win32' && !/\.[a-z0-9]+$/i.test(configured)) {
        candidates.push(`${configured}.exe`, `${configured}.cmd`);
      }
    } else {
      const pathEnv = process.env.PATH ?? process.env.Path ?? '';
      const dirs = pathEnv.split(path.delimiter).filter(Boolean);
      if (process.platform === 'win32') {
        if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, 'npm'));
        dirs.push('C:\\Program Files\\nodejs');
      }

      for (const dir of dirs) {
        if (process.platform === 'win32') {
          const lower = configured.toLowerCase();
          if (lower.endsWith('.exe') || lower.endsWith('.cmd')) {
            candidates.push(path.join(dir, configured));
          } else {
            candidates.push(
              path.join(dir, `${configured}.exe`),
              path.join(dir, `${configured}.cmd`),
              path.join(dir, configured),
            );
          }
        } else {
          candidates.push(path.join(dir, configured));
        }
      }
    }

    for (const candidate of [...new Set(candidates)]) {
      if (!existsSync(candidate)) continue;
      try {
        if (statSync(candidate).isDirectory()) continue;
      } catch {
        continue;
      }
      if (process.platform === 'win32' && candidate.toLowerCase().endsWith('.cmd')) {
        return this.resolveWindowsCmdShim(candidate) ?? candidate;
      }
      return candidate;
    }

    return configured;
  }

  /** Запускает CLI OpenCode и собирает stdout/stderr (для auth export/import). */
  execCapture(
    bin: string,
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
    input?: string,
    timeoutMs?: number,
  ): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let child;
      let settled = false;
      let timer: NodeJS.Timeout | null = null;
      const finish = (result: { code: number | null; stdout: string; stderr: string }) => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        resolve(result);
      };
      try {
        const isWindowsCmd = process.platform === 'win32' && bin.toLowerCase().endsWith('.cmd');
        if (isWindowsCmd) {
          const quoted = [bin, ...args].map((arg) => `"${arg.replace(/"/g, '""')}"`).join(' ');
          child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${quoted}"`], {
            cwd,
            shell: false,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
            env,
          });
        } else {
          child = spawn(bin, args, {
            cwd,
            shell: false,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
            env,
          });
        }
      } catch (error) {
        resolve({ code: 1, stdout: '', stderr: String(error) });
        return;
      }

      // Пайпы завершившегося процесса могут эмитить ECONNRESET/EPIPE —
      // без обработчика 'error' это уронит процесс сервера.
      child.stdin?.on('error', () => undefined);
      child.stdout?.on('error', () => undefined);
      child.stderr?.on('error', () => undefined);
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', (error) => {
        finish({ code: 1, stdout, stderr: stderr || error.message });
      });
      child.on('close', (code) => {
        finish({ code, stdout, stderr });
      });

      if (timeoutMs && timeoutMs > 0) {
        timer = setTimeout(() => {
          timer = null;
          try {
            child?.kill();
          } catch {
            // ignore
          }
          finish({ code: 1, stdout, stderr: stderr || 'timeout' });
        }, timeoutMs);
        timer.unref?.();
      }

      if (input !== undefined) child.stdin?.end(input);
      else child.stdin?.end();
    });
  }

  private buildOpencodeConfig(instructionsPath: string = this.harnessInstructionsPath) {
    const model = (
      this.config.get<string>('OPENCODE_MODEL') ||
      this.harnessPresets.getDefaultPreset()?.model ||
      ''
    ).trim();

    let mcp: Record<string, unknown> = {};
    const rawMcp = this.config.get<string>('OPENCODE_MCP')?.trim();
    if (rawMcp) {
      try {
        const parsed = JSON.parse(rawMcp);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          mcp = parsed as Record<string, unknown>;
        }
      } catch {
        mcp = {};
      }
    }

    const config: Record<string, unknown> = {
      $schema: 'https://opencode.ai/config.json',
      mcp,
      // Общие инструкции Dev Brain (в т.ч. hidden: true для glob в .spec/.task-manager)
      // подключаются ко всем сессиям harness без правки AGENTS.md проекта.
      instructions: [instructionsPath],
    };
    const providers = this.harnessPresets.buildOpencodeProviders();
    if (Object.keys(providers).length > 0) config.provider = providers;
    if (model) config.model = model;
    // Название сессии OpenCode генерирует сам в фоне скрытым агентом `title`;
    // кастомизируем только его промпт/модель, без отдельного вызова LLM.
    // Рядом всегда объявлен primary-агент RO (`dev-brain-ro`) для сессий
    // только чтения.
    const titleAgent = buildTitleAgentConfig(this.harnessPresets.getDataDir());
    config.agents = {
      ...(titleAgent ?? {}),
      ...buildRoAgentConfig(),
    };
    return config;
  }

  /**
   * Кладёт в `<DATA_DIR>/opencode/bin` обёртки `dev-brain`/`dev-brain.cmd`,
   * вызывающие скомпилированный CLI (`worktrees/dev-brain-cli.js`). Каталог
   * добавляется в PATH процесса OpenCode, чтобы harness мог вызывать
   * `dev-brain worktree merge` без ручных путей к скрипту.
   */
  private async ensureCliShim(): Promise<string> {
    const binDir = path.join(this.serviceDir, 'bin');
    const cliPath = path.join(__dirname, '..', 'worktrees', 'dev-brain-cli.js');
    const nodePath = process.execPath;
    await fs.mkdir(binDir, { recursive: true });
    const cmd = `@echo off\r\n"${nodePath}" "${cliPath}" %*\r\n`;
    const shNodePath = nodePath.replace(/\\/g, '/');
    const shCliPath = cliPath.replace(/\\/g, '/');
    const sh = `#!/bin/sh\nexec "${shNodePath}" "${shCliPath}" "$@"\n`;
    await Promise.all([
      fs.writeFile(path.join(binDir, 'dev-brain.cmd'), cmd, 'utf8'),
      fs.writeFile(path.join(binDir, 'dev-brain'), sh, 'utf8'),
    ]);
    if (process.platform !== 'win32') {
      await fs.chmod(path.join(binDir, 'dev-brain'), 0o755).catch(() => undefined);
    }
    return binDir;
  }

  /** Атомарная запись файла: временный файл рядом + rename (без частичного чтения). */
  private async writeFileAtomic(file: string, content: string): Promise<void> {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    await fs.writeFile(temp, content, 'utf8');
    await fs.rename(temp, file);
  }

  /**
   * Готовит изолированное окружение OpenCode: конфиг с провайдерами пресетов
   * и отдельные TMP/XDG-директории, не засоряющие проект пользователя.
   *
   * `userInstructionsProjectRoot` передаётся только для сессионных прогонов
   * (основной каталог проекта, в т.ч. для worktree-прогона): из него читается
   * пользовательский `.dev-brain/harness-instructions.md`. Служебные вызовы
   * (`completeText`/`streamText`, `deleteSession`, `recoverSessionAnswer`) этот
   * параметр не передают и всегда используют встроенные инструкции.
   */
  async prepareEnvironment(
    projectPath: string,
    options?: {
      config?: Record<string, unknown>;
      configPath?: string;
      warmLocalModels?: boolean;
      userInstructionsProjectRoot?: string | null;
    },
  ) {
    if (options?.warmLocalModels !== false) {
      await this.harnessPresets.warmLocalModels();
    }
    await this.migrateLegacyDataDir();
    const tempSubdirs = ['tmp', 'cache', 'state', 'config', 'appdata', 'localappdata'];
    await Promise.all([
      fs.mkdir(this.systemDir, { recursive: true }),
      fs.mkdir(this.tempDir, { recursive: true }),
      fs.mkdir(this.persistentDataDir, { recursive: true }),
      ...tempSubdirs.map((sub) => fs.mkdir(path.join(this.tempDir, sub), { recursive: true })),
    ]);

    const userInstructions = options?.userInstructionsProjectRoot
      ? loadProjectHarnessInstructions(options.userInstructionsProjectRoot)
      : null;
    const instructionsText = userInstructions ?? HARNESS_INSTRUCTIONS;
    // Пользовательские инструкции кладём в отдельный файл с хэшем текста:
    // параллельные прогоны разных проектов не перезаписывают инструкции друг
    // друга. Встроенный файл остаётся прежним `harness-instructions.md`.
    const instructionsPath = userInstructions
      ? path.join(
          this.systemDir,
          `harness-instructions-${createHash('sha256').update(userInstructions).digest('hex').slice(0, 16)}.md`,
        )
      : this.harnessInstructionsPath;
    await this.writeFileAtomic(instructionsPath, instructionsText);

    const configPath = options?.configPath ?? path.join(this.systemDir, 'opencode.json');
    await this.writeFileAtomic(
      configPath,
      JSON.stringify(options?.config ?? this.buildOpencodeConfig(instructionsPath), null, 2) + '\n',
    );

    const tmp = path.join(this.tempDir, 'tmp');
    const cliBinDir = await this.ensureCliShim();
    const workdir = path.resolve(projectPath);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      OPENCODE_WORKDIR: workdir,
      // На Windows Node не обновляет PWD/INIT_CWD при spawn(..., { cwd }),
      // поэтому шелл/инструменты OpenCode не должны видеть унаследованный
      // каталог сервера (основной проект) вместо каталога прогона (worktree).
      PWD: workdir,
      INIT_CWD: workdir,
      OPENCODE_CONFIG: configPath,
      TMP: tmp,
      TEMP: tmp,
      TMPDIR: tmp,
      XDG_CACHE_HOME: path.join(this.tempDir, 'cache'),
      XDG_DATA_HOME: this.persistentDataDir,
      XDG_STATE_HOME: path.join(this.tempDir, 'state'),
      XDG_CONFIG_HOME: path.join(this.tempDir, 'config'),
      APPDATA: path.join(this.tempDir, 'appdata'),
      LOCALAPPDATA: path.join(this.tempDir, 'localappdata'),
    };
    const pathKey =
      Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
    const currentPath = env[pathKey] ?? '';
    env[pathKey] = currentPath
      ? `${cliBinDir}${path.delimiter}${currentPath}`
      : cliBinDir;
    return { configPath, env };
  }

  /**
   * Best-effort удаляет сессию OpenCode (`opencode session delete <id> --standalone`)
   * в подготовленном окружении. Используется при удалении AI-чата: недоступность
   * OpenCode или ошибка команды не должны блокировать удаление записи сессии.
   */
  async deleteSession(
    sessionId: string,
    options: { projectPath?: string } = {},
  ): Promise<boolean> {
    if (!sessionId) return false;
    try {
      const cwd =
        options.projectPath && existsSync(options.projectPath)
          ? path.resolve(options.projectPath)
          : process.cwd();
      const prepared = await this.prepareEnvironment(cwd, { warmLocalModels: false });
      const bin = this.resolveBinary();
      const deleted = await this.execCapture(
        bin,
        ['session', 'delete', sessionId, '--standalone'],
        cwd,
        prepared.env,
        undefined,
        30000,
      );
      return deleted.code === 0;
    } catch {
      return false;
    }
  }

  /**
   * Аварийное восстановление ответа ассистента из собственного хранилища
   * OpenCode (`opencode session export <id> --standalone`). Используется, если
   * наш detached-прогон потерялся (нет result.json/событий), а OpenCode успел
   * сохранить сообщения сессии в своей базе.
   */
  async recoverSessionAnswer(
    sessionId: string,
    options: { projectPath?: string; prompt?: string } = {},
  ): Promise<OpencodeRecoveredAnswer | null> {
    if (!sessionId) return null;
    try {
      const cwd =
        options.projectPath && existsSync(options.projectPath)
          ? path.resolve(options.projectPath)
          : process.cwd();
      const prepared = await this.prepareEnvironment(cwd, { warmLocalModels: false });
      const bin = this.resolveBinary();
      const exported = await this.execCapture(
        bin,
        ['session', 'export', sessionId, '--standalone'],
        cwd,
        prepared.env,
        undefined,
        60000,
      );
      if (exported.code !== 0) return null;
      const raw = exported.stdout.trim();
      if (!raw) return null;
      const start = raw.indexOf('{');
      if (start < 0) return null;
      const parsed = JSON.parse(raw.slice(start)) as {
        messages?: Array<{
          id?: string;
          type?: string;
          text?: string;
          time?: { created?: number; completed?: number };
          content?: Array<Record<string, unknown>>;
        }>;
      };
      const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
      if (messages.length === 0) return null;

      let userIndex = -1;
      const prompt = options.prompt?.trim();
      if (prompt) {
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          const message = messages[i];
          if (
            message.type === 'user' &&
            typeof message.text === 'string' &&
            message.text.trim() === prompt
          ) {
            userIndex = i;
            break;
          }
        }
        if (userIndex === -1) return null;
      } else {
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          if (messages[i].type === 'user') {
            userIndex = i;
            break;
          }
        }
      }

      const readTime = (value: unknown): number | null =>
        typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
      let recoveredStartedAt = readTime(messages[userIndex]?.time?.created);
      let recoveredFinishedAt: number | null = null;

      const actions: OpencodeAction[] = [];
      const timeline: OpencodeTimelineSegment[] = [];
      const appendSegment = (type: 'text' | 'reasoning', chunk: string) => {
        if (!chunk) return;
        const last = timeline[timeline.length - 1];
        if (last && last.type === type) {
          last.content += chunk;
        } else {
          timeline.push({ type, content: chunk });
        }
      };

      let sawAssistant = false;
      for (let i = userIndex + 1; i < messages.length; i += 1) {
        const message = messages[i];
        if (message.type === 'user') break;
        if (message.type !== 'assistant') continue;
        sawAssistant = true;
        const assistantCreated = readTime(message.time?.created);
        const assistantCompleted = readTime(message.time?.completed);
        if (recoveredStartedAt === null && assistantCreated !== null) {
          recoveredStartedAt = assistantCreated;
        }
        const assistantFinished = assistantCompleted ?? assistantCreated;
        if (assistantFinished !== null) {
          recoveredFinishedAt = assistantFinished;
        }
        const parts = Array.isArray(message.content) ? message.content : [];
        for (const part of parts) {
          if (!part || typeof part !== 'object') continue;
          const partType = typeof part.type === 'string' ? part.type : '';
          if (partType === 'reasoning' || partType === 'text') {
            const textValue = typeof part.text === 'string' ? stripNullChars(part.text) : '';
            appendSegment(partType, textValue);
          } else if (partType === 'tool') {
            const state =
              part.state && typeof part.state === 'object'
                ? (part.state as Record<string, unknown>)
                : {};
            const rawStatus = typeof state.status === 'string' ? state.status : 'completed';
            const status =
              state.error || rawStatus === 'error' || rawStatus === 'failed'
                ? 'error'
                : rawStatus === 'running' || rawStatus === 'pending'
                  ? 'running'
                  : 'completed';
            const id =
              typeof part.id === 'string' && part.id
                ? part.id
                : `recovered-tool-${actions.length + 1}`;
            const name = typeof part.name === 'string' && part.name ? part.name : 'tool';
            const output =
              this.contentToText(state.content) ??
              (typeof state.output === 'string' ? stripNullChars(state.output) : undefined);
            const errorValue = state.error
              ? typeof state.error === 'string'
                ? state.error
                : JSON.stringify(state.error)
              : undefined;
            const time =
              part.time && typeof part.time === 'object'
                ? (part.time as Record<string, unknown>)
                : {};
            const startedAt = [time.start, time.created, time.begin].find(
              (value): value is number => typeof value === 'number',
            );
            const finishedAt = [time.end, time.completed, time.finish].find(
              (value): value is number => typeof value === 'number',
            );
            const action: OpencodeAction = {
              id,
              tool: name,
              status,
              title: name,
              ...(state.input !== undefined ? { input: state.input } : {}),
              ...(output ? { output } : {}),
              ...(errorValue ? { error: errorValue } : {}),
              ...(state.metadata &&
              typeof state.metadata === 'object' &&
              !Array.isArray(state.metadata)
                ? { metadata: state.metadata as Record<string, unknown> }
                : {}),
              ...(startedAt !== undefined ? { startedAt } : {}),
              ...(finishedAt !== undefined ? { finishedAt } : {}),
            };
            actions.push(action);
            timeline.push({ type: 'action', actionId: id });
          }
        }
      }
      if (!sawAssistant) return null;

      const text = timeline
        .filter(
          (segment): segment is Extract<OpencodeTimelineSegment, { type: 'text' }> =>
            segment.type === 'text',
        )
        .map((segment) => segment.content)
        .join('\n\n');
      const reasoning = timeline
        .filter(
          (segment): segment is Extract<OpencodeTimelineSegment, { type: 'reasoning' }> =>
            segment.type === 'reasoning',
        )
        .map((segment) => segment.content)
        .join('\n\n');

      return {
        sessionId,
        text,
        reasoning,
        actions,
        timeline,
        ...(recoveredStartedAt !== null ? { startedAt: recoveredStartedAt } : {}),
        ...(recoveredFinishedAt !== null ? { finishedAt: recoveredFinishedAt } : {}),
      };
    } catch {
      return null;
    }
  }

  /**
   * Импортирует глобальные credentials OpenCode (например, аккаунт для opencode-go)
   * в изолированный профиль, чтобы облачные модели были доступны при
   * изолированных XDG-директориях.
   */
  async ensureGlobalAuth(env: NodeJS.ProcessEnv, cwd: string): Promise<boolean> {
    const cached = this.authSynced;
    if (cached) return cached;

    const sync = (async () => {
      const bin = this.resolveBinary();
      const exported = await this.execCapture(
        bin,
        ['--standalone', 'auth', 'export', 'opencode'],
        process.cwd(),
        process.env,
      );
      const credentials = exported.stdout.trim();
      if (exported.code !== 0 || !credentials) return false;

      // Пустой экспорт (`[]`) означает, что глобальной авторизации нет:
      // не считаем синхронизацию успешной, иначе кэш заблокирует повторную
      // попытку после входа через `opencode auth login` или Dev Brain.
      let credentialCount = 0;
      try {
        const parsed = JSON.parse(credentials) as unknown;
        if (Array.isArray(parsed)) credentialCount = parsed.length;
      } catch {
        // Некорректный JSON — пробуем импортировать как есть.
      }
      if (credentialCount === 0) return false;

      const imported = await this.execCapture(
        bin,
        ['--standalone', 'auth', 'import'],
        cwd,
        env,
        credentials,
      );
      if (imported.code !== 0) return false;

      // `auth import` добавляет новые credentials, но не переключает активный
      // аккаунт в изолированном профиле, если там уже был сохранён другой
      // (например, после переподключения OpenCode Console с новым credential).
      // Явно активируем тот же credential, что активен в глобальном профиле.
      const activeId = this.findActiveCredentialId(credentials);
      if (!activeId) return true;

      const switched = await this.execCapture(
        bin,
        ['--standalone', 'auth', 'switch', 'opencode', activeId],
        cwd,
        env,
      );
      return switched.code === 0;
    })();

    const tracked = sync
      .catch(() => false)
      .then((ok) => {
        if (!ok) this.authSynced = null;
        return ok;
      });
    this.authSynced = tracked;
    return tracked;
  }

  /** Сбрасывает кэш синхронизации глобальной авторизации OpenCode. */
  resetAuthSyncCache(): void {
    this.authSynced = null;
  }

  private findActiveCredentialId(credentials: string): string | null {
    try {
      const parsed = JSON.parse(credentials) as unknown;
      if (!Array.isArray(parsed)) return null;
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue;
        const record = item as Record<string, unknown>;
        if (record.active === true && typeof record.id === 'string' && record.id) {
          return record.id;
        }
      }
    } catch {
      // некорректный JSON — оставляем как есть
    }
    return null;
  }

  /**
   * Сбрасывает кэш синхронизации credentials, если OpenCode сообщил о
   * протухшей/отозванной авторизации или недоступной облачной модели.
   * Следующий запрос заново импортирует актуальный credential из глобального
   * профиля.
   */
  private resetAuthSyncOnError(error: unknown): void {
    let text = '';
    if (typeof error === 'string') {
      text = error;
    } else if (error && typeof error === 'object') {
      const record = error as Record<string, unknown>;
      if (typeof record.message === 'string') text += ` ${record.message}`;
      if (record.payload !== undefined) {
        try {
          text += ` ${JSON.stringify(record.payload)}`;
        } catch {
          // ignore
        }
      }
      if (record.cause) {
        const cause = record.cause as Record<string, unknown>;
        if (cause && typeof cause.message === 'string') text += ` ${cause.message}`;
      }
    }
    if (
      /Reconnect OpenCode Console|OpencodeConsole\.SignedOut|Integration\.Authorization|ModelUnavailable|Model unavailable/i.test(
        text,
      )
    ) {
      this.authSynced = null;
    }
  }

  private parseModelRef(raw: string): OpencodeModelRef | null {
    const value = raw.trim();
    if (!value) return null;
    const hash = value.indexOf('#');
    const base = hash >= 0 ? value.slice(0, hash) : value;
    const variant = hash >= 0 ? value.slice(hash + 1).trim() : '';
    const slash = base.indexOf('/');
    if (slash <= 0 || slash === base.length - 1) return null;
    const ref: OpencodeModelRef = {
      providerID: base.slice(0, slash),
      id: base.slice(slash + 1),
    };
    if (variant) ref.variant = variant;
    return ref;
  }

  private contentToText(content: unknown): string | undefined {
    if (content === undefined || content === null) return undefined;
    if (typeof content === 'string') return stripNullChars(content);
    if (Array.isArray(content)) {
      const parts = content
        .map((item) => {
          if (typeof item === 'string') return stripNullChars(item);
          if (item && typeof item === 'object') {
            const record = item as Record<string, unknown>;
            if (record.type === 'text' && typeof record.text === 'string') {
              return stripNullChars(record.text);
            }
            if (record.type === 'file') {
              const name =
                typeof record.name === 'string' && record.name ? record.name : record.uri;
              return typeof name === 'string' ? `[файл: ${stripNullChars(name)}]` : '[файл]';
            }
            try {
              return stripNullChars(JSON.stringify(item));
            } catch {
              return stripNullChars(String(item));
            }
          }
          return stripNullChars(String(item));
        })
        .filter((part): part is string => Boolean(part));
      return parts.length ? parts.join('\n') : undefined;
    }
    if (typeof content === 'object') {
      try {
        return stripNullChars(JSON.stringify(content));
      } catch {
        return stripNullChars(String(content));
      }
    }
    return stripNullChars(String(content));
  }

  private normalizeForm(raw: Record<string, any>): OpencodeForm | null {
    const id = typeof raw.id === 'string' ? raw.id : '';
    const sessionID = typeof raw.sessionID === 'string' ? raw.sessionID : '';
    if (!id || !sessionID) return null;
    const fields = Array.isArray(raw.fields)
      ? (raw.fields.filter(
          (field: unknown) =>
            Boolean(field) &&
            typeof field === 'object' &&
            typeof (field as Record<string, unknown>).key === 'string' &&
            typeof (field as Record<string, unknown>).type === 'string',
        ) as OpencodeFormField[])
      : [];
    const metadata =
      raw.metadata && typeof raw.metadata === 'object' && !Array.isArray(raw.metadata)
        ? (raw.metadata as Record<string, unknown>)
        : undefined;
    return {
      id,
      sessionID,
      title: typeof raw.title === 'string' ? raw.title : '',
      ...(metadata ? { metadata } : {}),
      fields,
    };
  }

  private extractApiError(payload: unknown, status: number): string {
    if (typeof payload === 'string' && payload.trim()) return payload.trim();
    if (payload && typeof payload === 'object') {
      const record = payload as Record<string, unknown>;
      for (const key of ['error', 'message']) {
        const value = record[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
        if (value && typeof value === 'object') {
          const message = (value as Record<string, unknown>).message;
          if (typeof message === 'string' && message.trim()) return message.trim();
        }
      }
    }
    return `OpenCode API вернул ошибку ${status}`;
  }

  /**
   * Снимок файлов проекта (относительный путь -> mtime/size) без служебных
   * директорий вроде node_modules и .git. По разнице снимков определяем,
   * какие файлы созданы или изменены ассистентом.
   */
  private async collectProjectManifest(projectPath: string): Promise<ProjectFileManifest> {
    const manifest: ProjectFileManifest = {};
    const excludedRels = [
      this.serviceDir,
      path.join(this.harnessPresets.getDataDir(), 'cache'),
    ]
      .map((target) => path.relative(projectPath, target).split(path.sep).join('/'))
      .filter(
        (rel) => rel && rel !== '.' && !rel.startsWith('..') && !path.isAbsolute(rel),
      );
    const isExcluded = (relative: string) =>
      excludedRels.some((excluded) => relative === excluded || relative.startsWith(`${excluded}/`));

    const walk = async (dir: string, prefix: string) => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (IGNORED_DIRS.has(entry.name)) continue;
          if (isExcluded(relative)) continue;
          await walk(path.join(dir, entry.name), relative);
        } else if (entry.isFile()) {
          const stat = await fs.stat(path.join(dir, entry.name)).catch(() => null);
          if (!stat) continue;
          manifest[relative] = { mtimeMs: stat.mtimeMs, size: stat.size };
        }
      }
    };

    await walk(projectPath, '');
    return manifest;
  }

  private diffProjectManifests(
    before: ProjectFileManifest,
    after: ProjectFileManifest,
  ): string[] {
    return Object.keys(after)
      .filter((relative) => {
        const previous = before[relative];
        if (!previous) return true;
        return previous.mtimeMs !== after[relative].mtimeMs || previous.size !== after[relative].size;
      })
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  }

  private isModelNotFoundError(payload: unknown): boolean {
    if (!payload || typeof payload !== 'object') return false;
    const record = payload as Record<string, unknown>;
    return record._tag === 'ModelNotFoundError';
  }

  private isTimeoutError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const record = error as { name?: unknown; code?: unknown };
    return (
      record.name === 'TimeoutError' ||
      record.name === 'AbortError' ||
      record.code === 'ABORT_ERR'
    );
  }

  /**
   * Чистый одноразовый вызов LLM через stateless endpoint OpenCode
   * (`POST /api/experimental/generate/text`). Без сессии, инструментов, MCP,
   * истории и файлов проекта — на вход только собранный промпт.
   */
  async completeText(input: {
    prompt: string;
    model?: string | null;
    timeoutMs?: number;
  }): Promise<string> {
    const prompt = input.prompt?.trim();
    if (!prompt) throw new Error('Пустой запрос к LLM');

    const model = (
      input.model ||
      this.config.get<string>('OPENCODE_MODEL') ||
      this.harnessPresets.getDefaultPreset()?.model ||
      ''
    ).trim();
    const modelRef = model ? this.parseModelRef(model) : null;
    if (model && !modelRef) {
      throw new Error(`Некорректная модель OpenCode: ${model}`);
    }

    // Нейтральная рабочая директория вне проекта: OpenCode не должен видеть
    // файлы и инструкции проекта пользователя.
    const workspace = path.join(tmpdir(), 'dev-brain-commentary');
    await fs.mkdir(workspace, { recursive: true });

    const configPath = path.join(
      this.systemDir,
      'commentary',
      `opencode-${randomUUID()}.json`,
    );
    const config: Record<string, unknown> = {
      $schema: 'https://opencode.ai/config.json',
      mcp: {},
    };
    const providers = this.harnessPresets.buildOpencodeProviders();
    if (Object.keys(providers).length > 0) config.provider = providers;
    if (model) config.model = model;

    const prepared = await this.prepareEnvironment(workspace, { config, configPath });
    const env = prepared.env;

    let child: ChildProcess | null = null;
    try {
      if (model.startsWith('opencode-go/') || model.startsWith('opencode/')) {
        await this.ensureGlobalAuth(env, workspace);
      }
      const bin = this.resolveBinary();
      const server = await this.startOpencodeServer(bin, workspace, env, 20000);
      child = server.child;
      const timeoutMs =
        input.timeoutMs && input.timeoutMs > 0
          ? input.timeoutMs
          : this.readPositiveNumber('OPENCODE_COMMENT_TIMEOUT_MS', 60000);

      // После старта сервера провайдеры и модели подгружаются асинхронно:
      // первые запросы могут вернуть ModelNotFoundError, хотя модель есть.
      // readyDeadline ограничивает только окно повторов прогрева модели,
      // а сам запрос ждёт до общего дедлайна timeoutMs.
      const MODEL_READY_TIMEOUT_MS = 15000;
      const MODEL_READY_RETRY_INTERVAL_MS = 300;
      const overallDeadline = Date.now() + timeoutMs;
      const readyDeadline = Date.now() + Math.min(timeoutMs, MODEL_READY_TIMEOUT_MS);

      let parsed: unknown = null;
      for (;;) {
        const remainingMs = Math.max(1000, overallDeadline - Date.now());
        let response: Response;
        let raw: string;
        try {
          response = await fetch(`${server.baseUrl}/api/experimental/generate/text`, {
            method: 'POST',
            headers: {
              Authorization: server.authHeader,
              Accept: 'application/json',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ prompt, ...(modelRef ? { model: modelRef } : {}) }),
            signal: AbortSignal.timeout(remainingMs),
          });
          raw = await response.text();
        } catch (error) {
          if (this.isTimeoutError(error)) {
            const timeoutSeconds = Math.max(1, Math.round(timeoutMs / 1000));
            throw new Error(`LLM не ответила за отведённое время (${timeoutSeconds} с)`);
          }
          throw error;
        }
        parsed = null;
        if (raw) {
          try {
            parsed = JSON.parse(raw);
          } catch {
            parsed = raw;
          }
        }
        if (response.ok) break;

        const canRetry =
          this.isModelNotFoundError(parsed) &&
          Date.now() + MODEL_READY_RETRY_INTERVAL_MS < readyDeadline &&
          Date.now() + MODEL_READY_RETRY_INTERVAL_MS < overallDeadline;
        if (!canRetry) {
          throw new Error(this.extractApiError(parsed, response.status));
        }
        await new Promise((resolve) => setTimeout(resolve, MODEL_READY_RETRY_INTERVAL_MS));
      }

      const text = this.extractGeneratedText(parsed);
      if (!text.trim()) throw new Error('LLM вернула пустой ответ');
      return text;
    } catch (error) {
      this.resetAuthSyncOnError(error);
      throw error;
    } finally {
      if (child && !child.killed) {
        try {
          child.kill();
        } catch {
          // ignore
        }
      }
      try {
        await fs.unlink(configPath);
      } catch {
        // ignore
      }
    }
  }

  /**
   * Поточный вариант `completeText`: поднимает временный OpenCode-сервер,
   * создаёт одноразовую сессию с запретом всех инструментов в нейтральной
   * директории и стримит только текст ответа через SSE. Рассуждения модели
   * игнорируются.
   */
  async streamText(input: {
    prompt: string;
    model?: string | null;
    timeoutMs?: number;
    onDelta: (delta: string) => void;
  }): Promise<string> {
    const prompt = input.prompt?.trim();
    if (!prompt) throw new Error('Пустой запрос к LLM');

    const model = (
      input.model ||
      this.config.get<string>('OPENCODE_MODEL') ||
      this.harnessPresets.getDefaultPreset()?.model ||
      ''
    ).trim();
    const modelRef = model ? this.parseModelRef(model) : null;
    if (model && !modelRef) {
      throw new Error(`Некорректная модель OpenCode: ${model}`);
    }

    const workspace = path.join(tmpdir(), 'dev-brain-commentary');
    await fs.mkdir(workspace, { recursive: true });

    const configPath = path.join(
      this.systemDir,
      'commentary',
      `opencode-${randomUUID()}.json`,
    );
    const config: Record<string, unknown> = {
      $schema: 'https://opencode.ai/config.json',
      mcp: {},
    };
    const providers = this.harnessPresets.buildOpencodeProviders();
    if (Object.keys(providers).length > 0) config.provider = providers;
    if (model) config.model = model;

    const prepared = await this.prepareEnvironment(workspace, { config, configPath });
    const env = prepared.env;
    const timeoutMs =
      input.timeoutMs && input.timeoutMs > 0
        ? input.timeoutMs
        : this.readPositiveNumber('OPENCODE_COMMENT_TIMEOUT_MS', 60000);

    let child: ChildProcess | null = null;
    let sseAbort: AbortController | null = null;
    let timeoutTimer: NodeJS.Timeout | null = null;
    let streamSessionId: string | null = null;
    let serverBaseUrl = '';
    let serverAuthHeader = '';

    try {
      if (model.startsWith('opencode-go/') || model.startsWith('opencode/')) {
        await this.ensureGlobalAuth(env, workspace);
      }
      const bin = this.resolveBinary();
      const server = await this.startOpencodeServer(bin, workspace, env, 20000);
      child = server.child;
      serverBaseUrl = server.baseUrl;
      serverAuthHeader = server.authHeader;

      const request = async (
        endpoint: string,
        method = 'GET',
        body?: unknown,
        requestTimeoutMs = 30000,
      ): Promise<unknown> => {
        const response = await fetch(`${serverBaseUrl}${endpoint}`, {
          method,
          headers: {
            Authorization: serverAuthHeader,
            Accept: 'application/json',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(requestTimeoutMs),
        });
        const raw = await response.text();
        let parsed: unknown = null;
        if (raw) {
          try {
            parsed = JSON.parse(raw);
          } catch {
            parsed = raw;
          }
        }
        if (!response.ok) {
          throw new OpencodeApiError(
            this.extractApiError(parsed, response.status),
            response.status,
            parsed,
          );
        }
        return parsed;
      };

      const sseController = new AbortController();
      sseAbort = sseController;
      const sseResponse = await fetch(`${serverBaseUrl}/api/event`, {
        headers: {
          Authorization: serverAuthHeader,
          Accept: 'text/event-stream',
        },
        signal: sseController.signal,
      });
      if (!sseResponse.ok || !sseResponse.body) {
        throw new Error(`Поток событий OpenCode недоступен (${sseResponse.status})`);
      }

      let text = '';
      const textParts = new Map<string, string>();
      let done = false;
      let promptStarted = false;
      let failure: Error | null = null;
      let resolveDone!: () => void;
      const donePromise = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });

      const complete = () => {
        if (done) return;
        done = true;
        resolveDone();
      };
      const fail = (error: Error) => {
        if (!failure) failure = error;
        complete();
      };
      const appendText = (chunk: string) => {
        if (!chunk) return;
        text += chunk;
        input.onDelta(chunk);
      };
      const getPartKey = (data: Record<string, any>) =>
        `${String(data.assistantMessageID ?? '')}:${String(data.ordinal ?? 0)}`;

      const handleEvent = (event: OpencodeSseEvent) => {
        if (done) return;
        const type = event.type ?? '';
        if (!type) return;
        const data = (event.data ?? {}) as Record<string, any>;
        const sid = typeof data.sessionID === 'string' ? data.sessionID : null;
        if (!sid || sid !== streamSessionId) return;

        switch (type) {
          case 'session.text.started': {
            const key = getPartKey(data);
            if (!textParts.has(key)) textParts.set(key, '');
            break;
          }
          case 'session.text.delta': {
            const key = getPartKey(data);
            const delta = typeof data.delta === 'string' ? data.delta : '';
            if (!delta) break;
            if (!textParts.has(key)) textParts.set(key, '');
            textParts.set(key, (textParts.get(key) ?? '') + delta);
            appendText(delta);
            break;
          }
          case 'session.text.ended': {
            const key = getPartKey(data);
            const full = typeof data.text === 'string' ? data.text : '';
            const current = textParts.get(key) ?? '';
            if (full && current.length < full.length && full.startsWith(current)) {
              textParts.set(key, full);
              appendText(full.slice(current.length));
            } else if (full && !textParts.has(key)) {
              textParts.set(key, full);
              appendText(full);
            }
            break;
          }
          case 'session.execution.succeeded': {
            if (promptStarted) complete();
            break;
          }
          case 'session.execution.failed': {
            if (!promptStarted) break;
            const err = data.error as unknown;
            const message =
              err &&
              typeof err === 'object' &&
              typeof (err as Record<string, unknown>).message === 'string'
                ? String((err as Record<string, unknown>).message)
                : typeof err === 'string'
                  ? err
                  : 'Ошибка OpenCode';
            fail(new Error(message));
            break;
          }
          case 'session.execution.interrupted': {
            if (!promptStarted) break;
            fail(new Error('Выполнение OpenCode было прервано'));
            break;
          }
          default:
            // Рассуждения и прочие события не стримим и не обрабатываем.
            break;
        }
      };

      void (async () => {
        const reader = sseResponse.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let dataLines: string[] = [];
        try {
          while (true) {
            const { done: streamDone, value } = await reader.read();
            if (streamDone) break;
            buffer += decoder.decode(value, { stream: true });
            let newline = -1;
            while ((newline = buffer.indexOf('\n')) >= 0) {
              const line = buffer.slice(0, newline).replace(/\r$/, '');
              buffer = buffer.slice(newline + 1);
              if (line === '') {
                if (dataLines.length > 0) {
                  const payload = dataLines.join('\n');
                  dataLines = [];
                  try {
                    handleEvent(JSON.parse(payload) as OpencodeSseEvent);
                  } catch {
                    // ignore malformed event
                  }
                }
              } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trimStart());
              }
            }
          }
          if (dataLines.length > 0) {
            try {
              handleEvent(JSON.parse(dataLines.join('\n')) as OpencodeSseEvent);
            } catch {
              // ignore malformed event
            }
          }
          if (!done) fail(new Error('Поток событий OpenCode завершился до получения ответа'));
        } catch (error) {
          if (!sseController.signal.aborted && !done) {
            fail(error instanceof Error ? error : new Error(String(error)));
          }
        }
      })();

      timeoutTimer = setTimeout(() => {
        fail(new Error('LLM не ответила за отведённое время'));
      }, timeoutMs);

      const created = await request('/api/session', 'POST', {
        location: { directory: workspace },
        permissions: [{ action: '*', resource: '*', effect: 'deny' }],
        ...(modelRef ? { model: modelRef } : {}),
      });
      const createdData = ((created as Record<string, any> | null)?.data ?? created) as
        | Record<string, any>
        | null;
      const createdSessionId =
        createdData && typeof createdData.id === 'string' ? createdData.id : null;
      if (!createdSessionId) throw new Error('OpenCode не вернул идентификатор сессии');
      streamSessionId = createdSessionId;

      const sessionPath = `/api/session/${encodeURIComponent(createdSessionId)}`;
      if (modelRef) {
        await request(`${sessionPath}/model`, 'POST', { model: modelRef });
      }

      // Как и в completeText: после старта сервера провайдеры и модели
      // подгружаются асинхронно, поэтому первый prompt может вернуть ModelNotFoundError.
      const MODEL_READY_TIMEOUT_MS = 15000;
      const MODEL_READY_RETRY_INTERVAL_MS = 300;
      const overallDeadline = Date.now() + timeoutMs;
      const readyDeadline = Date.now() + Math.min(timeoutMs, MODEL_READY_TIMEOUT_MS);
      for (;;) {
        if (done) {
          throw failure ?? new Error('LLM не ответила за отведённое время');
        }
        promptStarted = true;
        try {
          const remainingMs = Math.max(1000, overallDeadline - Date.now());
          await request(`${sessionPath}/prompt`, 'POST', { text: prompt }, remainingMs);
          break;
        } catch (error) {
          if (done && failure) throw failure;
          const canRetry =
            error instanceof OpencodeApiError &&
            this.isModelNotFoundError(error.payload) &&
            Date.now() + MODEL_READY_RETRY_INTERVAL_MS < readyDeadline &&
            Date.now() + MODEL_READY_RETRY_INTERVAL_MS < overallDeadline;
          if (!canRetry) throw error;
          promptStarted = false;
          await new Promise((resolve) =>
            setTimeout(resolve, MODEL_READY_RETRY_INTERVAL_MS),
          );
        }
      }

      await donePromise;
      if (failure) throw failure;
      if (!text.trim()) throw new Error('LLM вернула пустой ответ');
      return text;
    } catch (error) {
      this.resetAuthSyncOnError(error);
      throw error;
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      try {
        sseAbort?.abort();
      } catch {
        // ignore
      }
      if (streamSessionId && serverBaseUrl && serverAuthHeader) {
        try {
          await fetch(
            `${serverBaseUrl}/api/session/${encodeURIComponent(streamSessionId)}`,
            {
              method: 'DELETE',
              headers: { Authorization: serverAuthHeader },
              signal: AbortSignal.timeout(2000),
            },
          );
        } catch {
          // ignore
        }
      }
      if (child && !child.killed) {
        try {
          child.kill();
        } catch {
          // ignore
        }
      }
      try {
        await fs.unlink(configPath);
      } catch {
        // ignore
      }
    }
  }

  private extractGeneratedText(payload: unknown): string {
    if (typeof payload === 'string') return payload;
    if (!payload || typeof payload !== 'object') return '';
    const record = payload as Record<string, unknown>;
    const data =
      record.data && typeof record.data === 'object'
        ? (record.data as Record<string, unknown>)
        : record;
    if (typeof data.text === 'string') return data.text;
    if (Array.isArray(data.content)) return this.contentToText(data.content) ?? '';
    return '';
  }

  startOpencodeServer(
    bin: string,
    cwd: string,
    env: NodeJS.ProcessEnv,
    timeoutMs: number,
  ): Promise<{ child: ChildProcess; baseUrl: string; authHeader: string }> {
    return new Promise((resolve, reject) => {
      const args = ['serve', '--hostname', '127.0.0.1', '--port', '0'];
      let child: ChildProcess;
      try {
        const isWindowsCmd =
          process.platform === 'win32' && bin.toLowerCase().endsWith('.cmd');
        if (isWindowsCmd) {
          const quoted = [bin, ...args]
            .map((arg) => `"${arg.replace(/"/g, '""')}"`)
            .join(' ');
          child = spawn(
            process.env.ComSpec || 'cmd.exe',
            ['/d', '/s', '/c', `"${quoted}"`],
            {
              cwd,
              shell: false,
              stdio: ['ignore', 'pipe', 'pipe'],
              windowsHide: true,
              env,
            },
          );
        } else {
          child = spawn(bin, args, {
            cwd,
            shell: false,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
            env,
          });
        }
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }

      let settled = false;
      let stdoutBuffer = '';
      let stderrTail = '';
      let url = '';
      let password = '';
      let timer: NodeJS.Timeout | null = null;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        try {
          if (!child.killed) child.kill();
        } catch {
          // ignore
        }
        reject(error);
      };
      timer = setTimeout(() => {
        fail(new Error('OpenCode сервер не запустился за отведённое время'));
      }, timeoutMs);

      const handleLine = (line: string) => {
        const listenMatch = /server listening on (https?:\/\/\S+)/i.exec(line);
        if (listenMatch) url = listenMatch[1];
        const passwordMatch = /server password (\S+)/i.exec(line);
        if (passwordMatch) password = passwordMatch[1];
        if (!settled && url && password) {
          settled = true;
          if (timer) clearTimeout(timer);
          const baseUrl = url.replace(/\/+$/, '');
          const authHeader = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
          resolve({ child, baseUrl, authHeader });
        }
      };

      child.stdout?.on('error', () => undefined);
      child.stderr?.on('error', () => undefined);
      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuffer += chunk.toString('utf8');
        const lines = stdoutBuffer.split('\n');
        stdoutBuffer = lines.pop() ?? '';
        for (const line of lines) handleLine(line.trim());
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
      });
      child.on('error', (error) => fail(error));
      child.on('exit', (code, signal) => {
        if (settled) return;
        const detail = stderrTail.trim();
        fail(
          new Error(
            `OpenCode сервер завершился (${code ?? signal ?? 'unknown'})${detail ? `: ${detail.slice(-500)}` : ''}`,
          ),
        );
      });
    });
  }

  /**
   * Запускает OpenCode в директории проекта пользователя.
   * Поднимает изолированный локальный сервер OpenCode и работает с его HTTP/SSE API,
   * чтобы получать потоковые дельты текста и рассуждений модели, а также события
   * инструментов (аргументы, результаты, ошибки) и id сессии.
   */
  async run(
    projectPath: string,
    prompt: string,
    options: OpencodeRunOptions,
  ): Promise<OpencodeResult> {
    const fail = (message: string): OpencodeResult => {
      options.onEvent({ type: 'error', content: message });
      return {
        text: '',
        reasoning: '',
        sessionId: options.sessionId ?? null,
        actions: [],
        timeline: [],
        usage: null,
        steps: 0,
        files: [],
        contextUsage: null,
        startedAt: null,
        finishedAt: Date.now(),
        error: message,
      };
    };

    const cwd = path.resolve(projectPath);
    try {
      if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
        return fail(`Директория проекта недоступна: ${cwd}`);
      }
    } catch (error) {
      return fail(
        `Директория проекта недоступна: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const model = (options.model || this.config.get<string>('OPENCODE_MODEL') || '').trim();
    const modelRef = model ? this.parseModelRef(model) : null;
    if (model && !modelRef) {
      return fail(`Некорректная модель OpenCode: ${model}`);
    }

    let prepared: { configPath: string; env: NodeJS.ProcessEnv } | null = null;
    let prepareError: unknown = null;
    // Свой opencode.json на каждый прогон: параллельные прогоны проектов (и
    // служебные вызовы) не перезаписывают config/instructions друг друга.
    const runConfigDir = path.join(this.systemDir, 'runs', randomUUID());
    const runConfigPath = path.join(runConfigDir, 'opencode.json');
    try {
      prepared = await this.prepareEnvironment(cwd, {
        configPath: runConfigPath,
        userInstructionsProjectRoot: options.projectRoot ?? cwd,
      });
    } catch (error) {
      prepareError = error;
    }
    if (!prepared) {
      return fail(
        `Не удалось подготовить окружение OpenCode: ${prepareError instanceof Error ? prepareError.message : String(prepareError)}`,
      );
    }
    const env = prepared.env;
    if (options.cliApiUrl) env.DEV_BRAIN_API_URL = options.cliApiUrl;
    if (options.cliToken) env.DEV_BRAIN_TOKEN = options.cliToken;
    if (options.appSessionId) env.DEV_BRAIN_SESSION_ID = options.appSessionId;

    if (model.startsWith('opencode-go/') || model.startsWith('opencode/')) {
      await this.ensureGlobalAuth(env, cwd);
    }

    const bin = this.resolveBinary();
    const configuredAgent = this.config.get<string>('OPENCODE_AGENT')?.trim();
    const safeMode = options.safeMode === true;
    const roMode = options.roMode === true;
    // Агент прогона: в RO — собственный RO-агент, иначе `OPENCODE_AGENT` или
    // встроенный `build`. Передаём всегда, чтобы выключение RO на уже
    // существующей сессии OpenCode возвращало её к не-RO агенту.
    const agent = roMode ? RO_AGENT_ID : configuredAgent || 'build';
    const sessionPermissions = roMode
      ? buildRoSessionPermissions(safeMode)
      : safeMode
        ? SAFE_MODE_PERMISSIONS
        : [];

    let beforeManifest: ProjectFileManifest | null = null;
    try {
      beforeManifest = await this.collectProjectManifest(cwd);
    } catch {
      beforeManifest = null;
    }

    return new Promise((resolve) => {
      let completed = false;
      let resultResolved = false;
      let files: string[] = [];
      let sessionId: string | null = options.sessionId ?? null;
      let sessionTitle: string | null = null;
      let text = '';
      let errorText: string | undefined;
      let steps = 0;
      let usage: OpencodeUsage | null = null;
      let contextUsage: OpencodeContextUsage | null = null;
      let interrupted = false;
      let userInterruptRequested = false;
      let contextRefreshPromise: Promise<void> | null = null;
      const actions: OpencodeAction[] = [];
      const actionIndex = new Map<string, number>();
      const timeline: OpencodeTimelineSegment[] = [];
      const pendingTools = new Map<string, PendingTool>();
      const pendingForms = new Map<string, OpencodeForm>();
      const textParts = new Map<string, string>();
      const reasoningParts = new Map<string, string>();
      const reasoningKeys: string[] = [];
      let child: ChildProcess | null = null;
      let sseAbort: AbortController | null = null;
      let stopping = false;
      let promptStarted = false;
      let runStartedAtMs: number | null = null;
      let runFinishedAtMs: number | null = null;
      let pendingPermissionCount = 0;
      let resolveDone!: () => void;
      const donePromise = new Promise<void>((r) => {
        resolveDone = r;
      });
      let baseUrl = '';
      let authHeader = '';
      let doneEmitted = false;
      let retryCount = 0;
      const overallTimeoutMs = this.readPositiveNumber(
        'OPENCODE_RUN_TIMEOUT_MS',
        60 * 60 * 1000,
      );
      const idleTimeoutMs = this.readPositiveNumber(
        'OPENCODE_IDLE_TIMEOUT_MS',
        10 * 60 * 1000,
      );
      const maxRetries = this.readPositiveNumber('OPENCODE_MAX_RETRIES', 5);
      const startedAt = Date.now();
      let lastActivityAt = startedAt;
      let watchdogTimer: NodeJS.Timeout | null = null;

      const emit = (event: OpencodeEvent) => {
        lastActivityAt = Date.now();
        options.onEvent(event);
      };

      const applySessionTitle = (rawTitle: unknown) => {
        const next = typeof rawTitle === 'string' ? rawTitle.trim() : '';
        if (!next || next === sessionTitle) return;
        sessionTitle = next;
        emit({ type: 'title', content: next, title: next });
      };

      const appendText = (chunk: string) => {
        if (!chunk) return;
        text += chunk;
        const last = timeline[timeline.length - 1];
        if (last?.type === 'text') last.content += chunk;
        else timeline.push({ type: 'text', content: chunk });
        emit({ type: 'delta', content: chunk });
      };

      const appendReasoning = (chunk: string) => {
        if (!chunk) return;
        const last = timeline[timeline.length - 1];
        if (last?.type === 'reasoning') last.content += chunk;
        else timeline.push({ type: 'reasoning', content: chunk });
        emit({ type: 'reasoning', content: chunk });
      };

      const getReasoning = () =>
        reasoningKeys
          .map((key) => reasoningParts.get(key) ?? '')
          .filter(Boolean)
          .join('\n\n');

      const ensureReasoningKey = (key: string) => {
        if (reasoningParts.has(key)) return;
        const hasPrevious = reasoningKeys.some(
          (existing) => (reasoningParts.get(existing) ?? '').length > 0,
        );
        reasoningParts.set(key, '');
        reasoningKeys.push(key);
        if (hasPrevious) appendReasoning('\n\n');
      };

      const complete = (error?: string) => {
        if (completed) return;
        completed = true;
        if (runFinishedAtMs === null) runFinishedAtMs = Date.now();
        if (watchdogTimer) {
          clearInterval(watchdogTimer);
          watchdogTimer = null;
        }
        if (error && !errorText) errorText = error;
        resolveDone();
      };

      watchdogTimer = setInterval(() => {
        if (completed) return;
        const now = Date.now();
        // Пока OpenCode ждёт ответа пользователя на вопрос или подтверждения действия,
        // бездействие модели не считается таймаутом.
        if (
          pendingForms.size === 0 &&
          pendingPermissionCount === 0 &&
          now - lastActivityAt > idleTimeoutMs
        ) {
          const message = `OpenCode не отвечает более ${Math.round(idleTimeoutMs / 1000)} с — выполнение остановлено`;
          if (!errorText) errorText = message;
          emit({ type: 'error', content: message });
          complete(message);
          return;
        }
        if (now - startedAt > overallTimeoutMs) {
          const message = `Превышено время выполнения OpenCode (${Math.round(overallTimeoutMs / 60000)} мин)`;
          if (!errorText) errorText = message;
          emit({ type: 'error', content: message });
          complete(message);
        }
      }, 5000);
      watchdogTimer.unref?.();

      const upsertAction = (action: OpencodeAction) => {
        const index = actionIndex.get(action.id);
        if (index === undefined) {
          actionIndex.set(action.id, actions.length);
          actions.push(action);
          timeline.push({ type: 'action', actionId: action.id });
        } else {
          actions[index] = action;
        }
        emit({ type: 'tool', content: action.title || action.tool, action });
      };

      const apiRequest = async (
        endpoint: string,
        method = 'GET',
        body?: unknown,
        timeoutMs = 30000,
      ): Promise<unknown> => {
        const response = await fetch(`${baseUrl}${endpoint}`, {
          method,
          headers: {
            Authorization: authHeader,
            Accept: 'application/json',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(timeoutMs),
        });
        const raw = await response.text();
        let parsed: unknown = null;
        if (raw) {
          try {
            parsed = JSON.parse(raw);
          } catch {
            parsed = raw;
          }
        }
        if (!response.ok) {
          throw new OpencodeApiError(
            this.extractApiError(parsed, response.status),
            response.status,
          );
        }
        return parsed;
      };

      const replyForm = async (formId: string, answer: OpencodeFormAnswer): Promise<void> => {
        if (!sessionId) throw new Error('Сессия OpenCode ещё не создана');
        try {
          await apiRequest(
            `/api/session/${encodeURIComponent(sessionId)}/form/${encodeURIComponent(formId)}/reply`,
            'POST',
            { answer },
          );
        } catch (error) {
          if (
            error instanceof OpencodeApiError &&
            (error.status === 404 || error.status === 409)
          ) {
            if (pendingForms.delete(formId)) {
              emit({
                type: 'formSettled',
                content: 'Вопрос уже закрыт',
                formId,
                status: 'cancelled',
              });
            }
            return;
          }
          const message = error instanceof Error ? error.message : String(error);
          emit({ type: 'formError', content: message, formId });
        }
      };

      const cancelForm = async (formId: string, message?: string): Promise<void> => {
        if (!sessionId) throw new Error('Сессия OpenCode ещё не создана');
        try {
          const query = message ? `?message=${encodeURIComponent(message)}` : '';
          await apiRequest(
            `/api/session/${encodeURIComponent(sessionId)}/form/${encodeURIComponent(formId)}${query}`,
            'DELETE',
          );
        } catch (error) {
          if (
            error instanceof OpencodeApiError &&
            (error.status === 404 || error.status === 409)
          ) {
            if (pendingForms.delete(formId)) {
              emit({
                type: 'formSettled',
                content: 'Вопрос уже закрыт',
                formId,
                status: 'cancelled',
              });
            }
            return;
          }
          const messageText = error instanceof Error ? error.message : String(error);
          emit({ type: 'formError', content: messageText, formId });
        }
      };

      const modelLimitCache = new Map<string, { value: number; expiresAt: number }>();

      const resolveContextWindow = async (
        providerID: string | null,
        modelID: string | null,
      ): Promise<number> => {
        if (!modelID) return 0;
        const exactKey = `${providerID ?? ''}/${modelID}`;
        const cached = modelLimitCache.get(exactKey);
        if (cached && cached.expiresAt > Date.now()) return cached.value;
        let value = 0;
        try {
          const payload = await apiRequest(
            `/api/model?types=chat&location%5Bdirectory%5D=${encodeURIComponent(cwd)}`,
            'GET',
            undefined,
            5000,
          );
          const record = payload as Record<string, unknown> | null;
          const list = Array.isArray(record?.data)
            ? (record!.data as Array<Record<string, unknown>>)
            : Array.isArray(payload)
              ? (payload as Array<Record<string, unknown>>)
              : [];
          let match = providerID
            ? list.find(
                (item) =>
                  item.providerID === providerID &&
                  (item.modelID === modelID || item.id === modelID),
              )
            : undefined;
          // Провайдер может отличаться (например, алиас opencode-go/opencode) —
          // ищем ту же модель по modelID среди доступных провайдеров.
          if (!match) {
            match = list.find((item) => item.modelID === modelID || item.id === modelID);
          }
          const limit =
            match?.limit && typeof match.limit === 'object'
              ? Number((match.limit as Record<string, unknown>).context)
              : 0;
          if (Number.isFinite(limit) && limit > 0) value = limit;
        } catch {
          value = 0;
        }
        modelLimitCache.set(exactKey, { value, expiresAt: Date.now() + 30000 });
        return value;
      };

      const readContextUsage = async (): Promise<OpencodeContextUsage | null> => {
        if (!baseUrl || !sessionId) return null;
        try {
          const payload = await apiRequest(
            `/api/experimental/session/${encodeURIComponent(sessionId)}/context/usage?topItems=1`,
            'GET',
            undefined,
            5000,
          );
          const record = payload as Record<string, unknown> | null;
          const raw =
            record?.data && typeof record.data === 'object'
              ? (record.data as Record<string, unknown>)
              : record;
          if (!raw) return null;
          const windowInfo =
            raw.window && typeof raw.window === 'object'
              ? (raw.window as Record<string, unknown>)
              : {};
          const measured = Number(windowInfo.measured);
          const estimated = Number(raw.estimatedTotal);
          const usedTokens = Math.max(
            0,
            Number.isFinite(measured) && measured > 0
              ? measured
              : Number.isFinite(estimated)
                ? estimated
                : 0,
          );
          const modelInfo =
            windowInfo.model && typeof windowInfo.model === 'object'
              ? (windowInfo.model as Record<string, unknown>)
              : null;
          const providerID =
            modelInfo && typeof modelInfo.providerID === 'string'
              ? modelInfo.providerID
              : modelRef?.providerID ?? null;
          const modelID =
            modelInfo && typeof modelInfo.id === 'string'
              ? modelInfo.id
              : modelRef?.id ?? null;
          let contextWindow = Number(windowInfo.limit);
          if (!Number.isFinite(contextWindow) || contextWindow < 0) contextWindow = 0;
          if (contextWindow <= 0 && modelID) {
            contextWindow = await resolveContextWindow(providerID, modelID);
          }
          if (contextWindow <= 0 && usedTokens <= 0) return null;
          const percent =
            contextWindow > 0
              ? Math.min(100, Math.round((usedTokens / contextWindow) * 1000) / 10)
              : null;
          const modelLabel =
            providerID && modelID ? `${providerID}/${modelID}` : modelID ?? model ?? null;
          return {
            contextWindow,
            usedTokens,
            percent,
            ...(modelLabel ? { model: modelLabel } : {}),
            updatedAt: Date.now(),
          };
        } catch {
          return null;
        }
      };

      const refreshContextUsage = (notify: boolean) => {
        if (!baseUrl || !sessionId) return;
        const task = (async () => {
          const latest = await readContextUsage();
          if (!latest) return;
          contextUsage = latest;
          if (notify && !completed) {
            emit({ type: 'context', content: 'Контекст обновлён', context: latest });
          }
        })();
        contextRefreshPromise = task.then(
          () => undefined,
          () => undefined,
        );
      };

      const interrupt = async (): Promise<void> => {
        if (completed) return;
        userInterruptRequested = true;
        if (!promptStarted || !sessionId || !baseUrl) {
          interrupted = true;
          emit({ type: 'status', content: 'Выполнение остановлено пользователем' });
          complete();
          return;
        }
        let response: unknown = null;
        try {
          response = await apiRequest(
            `/api/session/${encodeURIComponent(sessionId)}/interrupt`,
            'POST',
            undefined,
            10000,
          );
        } catch {
          if (completed) return;
          // Пользователь нажал Stop — останавливаем прогон локально даже при ошибке API.
          interrupted = true;
          emit({ type: 'status', content: 'Выполнение остановлено пользователем' });
          complete();
          return;
        }
        if (completed) return;
        const record = response as Record<string, unknown> | null;
        const data =
          record?.data && typeof record.data === 'object'
            ? (record.data as Record<string, unknown>)
            : record;
        const didInterrupt = Boolean(data?.interrupted);
        if (!didInterrupt) {
          interrupted = true;
          emit({ type: 'status', content: 'Выполнение остановлено пользователем' });
          complete();
          return;
        }
        // OpenCode принял interrupt и пришлёт session.execution.interrupted;
        // на случай, если событие потеряется, завершаем прогон по таймеру.
        const fallbackTimer = setTimeout(() => {
          if (completed) return;
          interrupted = true;
          emit({ type: 'status', content: 'Выполнение остановлено пользователем' });
          complete();
        }, 4000);
        fallbackTimer.unref?.();
      };

      const getPartKey = (data: Record<string, any>) =>
        `${String(data.assistantMessageID ?? '')}:${String(data.ordinal ?? 0)}`;

      const handleEvent = (event: OpencodeSseEvent) => {
        const type = event.type ?? '';
        if (!type) return;
        // Название сессии OpenCode может прийти уже после завершения ответа —
        // фиксируем его до проверки completed, чтобы не потерять обновление.
        if (type === 'session.renamed') {
          const renamed = (event.data ?? {}) as Record<string, any>;
          const renamedSessionId =
            typeof renamed.sessionID === 'string' ? renamed.sessionID : null;
          if (renamedSessionId && renamedSessionId === sessionId) {
            applySessionTitle(renamed.title);
          }
          return;
        }
        if (completed) return;

        if (type === 'permission.asked') {
          const data = (event.data ?? {}) as Record<string, any>;
          const request = parsePermissionRequest(data);
          if (!request) return;
          lastActivityAt = Date.now();
          const sendReply = async (decision: 'once' | 'reject', message?: string) => {
            await apiRequest(
              `/api/session/${encodeURIComponent(request.sessionID)}/permission/${encodeURIComponent(request.id)}/reply`,
              'POST',
              {
                decision,
                ...(decision === 'reject' && message ? { message } : {}),
              },
            );
          };

          if (!options.onPermissionRequest) {
            void sendReply('reject', REJECTED_WITHOUT_UI_MESSAGE).catch(() => undefined);
            return;
          }

          // Не блокируем чтение SSE: ждём решения пользователя в отдельной задаче.
          pendingPermissionCount += 1;
          void (async () => {
            try {
              const reply = await options.onPermissionRequest!(request);
              const decision = reply.decision === 'once' ? 'once' : 'reject';
              await sendReply(decision, reply.message);
              emit({
                type: 'permissionSettled',
                content: decision === 'once' ? 'Действие разрешено' : 'Действие отклонено',
                requestId: request.id,
                decision,
              });
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              if (
                error instanceof OpencodeApiError &&
                (error.status === 404 || error.status === 409)
              ) {
                emit({
                  type: 'permissionSettled',
                  content: 'Запрос разрешения уже закрыт',
                  requestId: request.id,
                });
                return;
              }
              emit({ type: 'error', content: `Не удалось ответить на запрос разрешения: ${message}` });
              emit({
                type: 'permissionSettled',
                content: 'Запрос разрешения закрыт с ошибкой',
                requestId: request.id,
                decision: 'reject',
              });
            } finally {
              lastActivityAt = Date.now();
              pendingPermissionCount = Math.max(0, pendingPermissionCount - 1);
            }
          })();
          return;
        }

        if (type === 'permission.replied') {
          const data = (event.data ?? {}) as Record<string, any>;
          const requestId = typeof data.requestID === 'string' ? data.requestID : null;
          if (requestId) {
            emit({
              type: 'permissionSettled',
              content: 'Ответ на запрос разрешения отправлен',
              requestId,
              ...(typeof data.reply === 'string' ? { decision: data.reply } : {}),
            });
          }
          return;
        }

        if (type === 'form.created') {
          const data = (event.data ?? {}) as Record<string, any>;
          const rawForm = (data.form ?? {}) as Record<string, any>;
          const formSession = typeof rawForm.sessionID === 'string' ? rawForm.sessionID : null;
          if (!formSession || formSession !== sessionId) return;
          const form = this.normalizeForm(rawForm);
          if (!form) return;
          pendingForms.set(form.id, form);
          emit({ type: 'status', content: 'OpenCode ожидает ответа на вопрос…' });
          emit({
            type: 'form',
            content: form.title || 'OpenCode задаёт вопрос',
            form,
          });
          return;
        }

        const data = (event.data ?? {}) as Record<string, any>;
        const sid = typeof data.sessionID === 'string' ? data.sessionID : null;
        if (!sid || sid !== sessionId) return;

        switch (type) {
          case 'session.step.started': {
            emit({ type: 'step', content: 'Шаг OpenCode' });
            emit({ type: 'status', content: 'Модель приступила к работе…' });
            break;
          }
          case 'session.step.first-token': {
            retryCount = 0;
            emit({ type: 'status', content: 'Модель формирует ответ…' });
            break;
          }
          case 'session.step.ended': {
            steps += 1;
            if (!usage) {
              usage = { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
            }
            const tokens = (data.tokens ?? {}) as Record<string, any>;
            const cache = (tokens.cache ?? {}) as Record<string, any>;
            usage.cost += Number(data.cost ?? 0) || 0;
            usage.input += Number(tokens.input ?? 0) || 0;
            usage.output += Number(tokens.output ?? 0) || 0;
            usage.reasoning += Number(tokens.reasoning ?? 0) || 0;
            usage.cacheRead += Number(cache.read ?? 0) || 0;
            usage.cacheWrite += Number(cache.write ?? 0) || 0;
            refreshContextUsage(true);
            break;
          }
          case 'session.text.started': {
            const key = getPartKey(data);
            if (!textParts.has(key)) textParts.set(key, '');
            emit({ type: 'status', content: 'Модель генерирует ответ…' });
            break;
          }
          case 'session.text.delta': {
            const key = getPartKey(data);
            const delta = typeof data.delta === 'string' ? data.delta : '';
            if (!delta) break;
            if (!textParts.has(key)) textParts.set(key, '');
            textParts.set(key, (textParts.get(key) ?? '') + delta);
            appendText(delta);
            break;
          }
          case 'session.text.ended': {
            const key = getPartKey(data);
            const full = typeof data.text === 'string' ? data.text : '';
            const current = textParts.get(key) ?? '';
            if (full && current.length < full.length && full.startsWith(current)) {
              const suffix = full.slice(current.length);
              textParts.set(key, full);
              appendText(suffix);
            } else if (full && !textParts.has(key)) {
              textParts.set(key, full);
              appendText(full);
            }
            break;
          }
          case 'session.reasoning.started': {
            ensureReasoningKey(getPartKey(data));
            emit({ type: 'status', content: 'Модель рассуждает…' });
            break;
          }
          case 'session.reasoning.delta': {
            const key = getPartKey(data);
            const delta = typeof data.delta === 'string' ? data.delta : '';
            if (!delta) break;
            ensureReasoningKey(key);
            reasoningParts.set(key, (reasoningParts.get(key) ?? '') + delta);
            appendReasoning(delta);
            break;
          }
          case 'session.reasoning.ended': {
            const key = getPartKey(data);
            const full = typeof data.text === 'string' ? data.text : '';
            ensureReasoningKey(key);
            const current = reasoningParts.get(key) ?? '';
            if (full && current.length < full.length && full.startsWith(current)) {
              const suffix = full.slice(current.length);
              reasoningParts.set(key, full);
              appendReasoning(suffix);
            } else if (full && !current) {
              reasoningParts.set(key, full);
              appendReasoning(full);
            }
            break;
          }
          case 'session.tool.input.started': {
            const id = typeof data.id === 'string' ? data.id : null;
            if (!id) break;
            const name = typeof data.name === 'string' && data.name ? data.name : 'tool';
            const startedAt = event.created ?? Date.now();
            pendingTools.set(id, { name, input: {}, startedAt });
            emit({ type: 'status', content: `Подготовка инструмента: ${name}` });
            upsertAction({
              id,
              tool: name,
              status: 'running',
              title: name,
              input: {},
              startedAt,
            });
            break;
          }
          case 'session.tool.input.delta':
          case 'session.tool.input.ended': {
            const id = typeof data.id === 'string' ? data.id : null;
            if (!id) break;
            const existing = pendingTools.get(id);
            if (!existing) break;
            const rawInput =
              type === 'session.tool.input.ended'
                ? typeof data.text === 'string'
                  ? data.text
                  : existing.rawInput
                : `${existing.rawInput ?? ''}${typeof data.delta === 'string' ? data.delta : ''}`;
            pendingTools.set(id, { ...existing, rawInput });
            upsertAction({
              id,
              tool: existing.name,
              status: 'running',
              title: existing.name,
              input: rawInput || existing.input,
              startedAt: existing.startedAt,
            });
            break;
          }
          case 'session.tool.called': {
            const id = typeof data.id === 'string' ? data.id : null;
            if (!id) break;
            const existing = pendingTools.get(id);
            const name = existing?.name ?? 'tool';
            const input = data.input ?? {};
            const startedAt = existing?.startedAt ?? event.created ?? Date.now();
            pendingTools.set(id, {
              name,
              input,
              rawInput: existing?.rawInput,
              metadata: existing?.metadata,
              startedAt,
            });
            emit({ type: 'status', content: `Выполняется инструмент: ${name}` });
            upsertAction({
              id,
              tool: name,
              status: 'running',
              title: name,
              input,
              startedAt,
            });
            break;
          }
          case 'session.tool.progress': {
            const id = typeof data.id === 'string' ? data.id : null;
            if (!id) break;
            const existing = pendingTools.get(id);
            if (!existing) break;
            const metadata =
              data.metadata && typeof data.metadata === 'object'
                ? (data.metadata as Record<string, unknown>)
                : existing.metadata;
            pendingTools.set(id, { ...existing, metadata });
            upsertAction({
              id,
              tool: existing.name,
              status: 'running',
              title: existing.name,
              input: existing.input,
              metadata,
              startedAt: existing.startedAt,
            });
            break;
          }
          case 'session.tool.success':
          case 'session.tool.failed': {
            const id = typeof data.id === 'string' ? data.id : null;
            if (!id) break;
            const existing = pendingTools.get(id);
            const name = existing?.name ?? 'tool';
            const input = existing?.input ?? {};
            const metadata =
              data.metadata && typeof data.metadata === 'object'
                ? (data.metadata as Record<string, unknown>)
                : existing?.metadata;
            const output = this.contentToText(data.content);
            const startedAt = existing?.startedAt ?? event.created ?? Date.now();
            const finishedAt = event.created ?? Date.now();
            emit({
              type: 'status',
              content:
                type === 'session.tool.success'
                  ? `Инструмент ${name} завершён`
                  : `Ошибка инструмента: ${name}`,
            });
            if (type === 'session.tool.success') {
              upsertAction({
                id,
                tool: name,
                status: 'completed',
                title: name,
                input,
                output,
                metadata,
                startedAt,
                finishedAt,
              });
            } else {
              const err = data.error as unknown;
              const errorMessage =
                typeof err === 'string'
                  ? err
                  : err &&
                      typeof err === 'object' &&
                      typeof (err as Record<string, unknown>).message === 'string'
                    ? String((err as Record<string, unknown>).message)
                    : err
                      ? JSON.stringify(err)
                      : 'Ошибка инструмента';
              upsertAction({
                id,
                tool: name,
                status: 'error',
                title: name,
                input,
                output,
                error: errorMessage,
                metadata,
                startedAt,
                finishedAt,
              });
            }
            break;
          }
          case 'form.replied': {
            const formId = typeof data.id === 'string' ? data.id : null;
            if (!formId) break;
            pendingForms.delete(formId);
            const answer =
              data.answer && typeof data.answer === 'object' && !Array.isArray(data.answer)
                ? (data.answer as OpencodeFormAnswer)
                : undefined;
            emit({
              type: 'formSettled',
              content: 'Ответ на вопрос отправлен',
              formId,
              status: 'answered',
              ...(answer ? { answer } : {}),
            });
            break;
          }
          case 'form.cancelled': {
            const formId = typeof data.id === 'string' ? data.id : null;
            if (!formId) break;
            pendingForms.delete(formId);
            emit({
              type: 'formSettled',
              content: 'Вопрос отменён',
              formId,
              status: 'cancelled',
            });
            break;
          }
          case 'session.step.failed': {
            const message =
              typeof data.error === 'object' &&
              data.error &&
              typeof (data.error as Record<string, unknown>).message === 'string'
                ? String((data.error as Record<string, unknown>).message)
                : null;
            if (message) emit({ type: 'error', content: message });
            break;
          }
          case 'session.retry.scheduled': {
            retryCount += 1;
            const attemptNumber = Number(data.attempt);
            const effectiveAttempt =
              Number.isFinite(attemptNumber) && attemptNumber > 0
                ? Math.max(retryCount, Math.floor(attemptNumber))
                : retryCount;
            if (effectiveAttempt > maxRetries) {
              const message = `OpenCode не смог подключиться к модели после ${effectiveAttempt} попыток. Проверьте соединение и доступность LLM, затем отправьте сообщение ещё раз.`;
              if (!errorText) errorText = message;
              emit({ type: 'error', content: message });
              complete(message);
              break;
            }
            emit({
              type: 'status',
              content:
                effectiveAttempt > 0
                  ? `Повторная попытка OpenCode №${effectiveAttempt}…`
                  : 'Повторная попытка OpenCode…',
            });
            break;
          }
          case 'session.execution.succeeded': {
            if (promptStarted) complete();
            break;
          }
          case 'session.execution.failed': {
            if (!promptStarted) break;
            const err = data.error as unknown;
            const message =
              err &&
              typeof err === 'object' &&
              typeof (err as Record<string, unknown>).message === 'string'
                ? String((err as Record<string, unknown>).message)
                : typeof err === 'string'
                  ? err
                  : 'Ошибка OpenCode';
            errorText = errorText ?? message;
            this.resetAuthSyncOnError(message);
            emit({ type: 'error', content: message });
            complete();
            break;
          }
          case 'session.execution.interrupted': {
            if (!promptStarted) break;
            interrupted = true;
            const reason = typeof data.reason === 'string' ? data.reason : '';
            if (reason && reason !== 'user' && !userInterruptRequested) {
              const message = 'Выполнение OpenCode было прервано';
              errorText = errorText ?? message;
              emit({ type: 'error', content: message });
            } else {
              emit({ type: 'status', content: 'Выполнение остановлено пользователем' });
            }
            complete();
            break;
          }
          default:
            break;
        }
      };

      const cleanup = () => {
        stopping = true;
        if (watchdogTimer) {
          clearInterval(watchdogTimer);
          watchdogTimer = null;
        }
        sseAbort?.abort();
        sseAbort = null;
        if (child && !child.killed) {
          try {
            child.kill();
          } catch {
            // ignore
          }
        }
      };

      const execute = async () => {
        try {
          const serverInfo = await new Promise<{ url: string; password: string }>(
            (resolveStart, rejectStart) => {
              let stdoutBuffer = '';
              let stderrTail = '';
              let url = '';
              let password = '';
              let started = false;
              const timer = setTimeout(() => {
                if (started) return;
                started = true;
                rejectStart(new Error('OpenCode сервер не запустился за отведённое время'));
              }, 20000);

              const args = ['serve', '--hostname', '127.0.0.1', '--port', '0'];
              let serverChild: ChildProcess;
              try {
                const isWindowsCmd =
                  process.platform === 'win32' && bin.toLowerCase().endsWith('.cmd');
                if (isWindowsCmd) {
                  const quoted = [bin, ...args]
                    .map((arg) => `"${arg.replace(/"/g, '""')}"`)
                    .join(' ');
                  serverChild = spawn(
                    process.env.ComSpec || 'cmd.exe',
                    ['/d', '/s', '/c', `"${quoted}"`],
                    {
                      cwd,
                      shell: false,
                      stdio: ['ignore', 'pipe', 'pipe'],
                      windowsHide: true,
                      env,
                    },
                  );
                } else {
                  serverChild = spawn(bin, args, {
                    cwd,
                    shell: false,
                    stdio: ['ignore', 'pipe', 'pipe'],
                    windowsHide: true,
                    env,
                  });
                }
              } catch (error) {
                clearTimeout(timer);
                rejectStart(error instanceof Error ? error : new Error(String(error)));
                return;
              }
              child = serverChild;

              const handleLine = (line: string) => {
                const listenMatch = /server listening on (https?:\/\/\S+)/i.exec(line);
                if (listenMatch) url = listenMatch[1];
                const passwordMatch = /server password (\S+)/i.exec(line);
                if (passwordMatch) password = passwordMatch[1];
                if (!started && url && password) {
                  started = true;
                  clearTimeout(timer);
                  resolveStart({ url, password });
                }
              };

              serverChild.stdout?.on('error', () => undefined);
              serverChild.stderr?.on('error', () => undefined);
              serverChild.stdout?.on('data', (chunk: Buffer) => {
                stdoutBuffer += chunk.toString('utf8');
                const lines = stdoutBuffer.split('\n');
                stdoutBuffer = lines.pop() ?? '';
                for (const line of lines) handleLine(line.trim());
              });
              serverChild.stderr?.on('data', (chunk: Buffer) => {
                stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
              });
              serverChild.on('error', (error) => {
                if (!started) {
                  started = true;
                  clearTimeout(timer);
                  rejectStart(error);
                  return;
                }
                if (!stopping && !completed) {
                  const message = `OpenCode недоступен: ${error.message}`;
                  errorText = errorText ?? message;
                  emit({ type: 'error', content: message });
                  complete();
                }
              });
              serverChild.on('exit', (code, signal) => {
                if (!started) {
                  started = true;
                  clearTimeout(timer);
                  const detail = stderrTail.trim();
                  rejectStart(
                    new Error(
                      detail || `OpenCode сервер завершился (${code ?? signal ?? 'unknown'})`,
                    ),
                  );
                  return;
                }
                if (!stopping && !completed) {
                  const detail = stderrTail.trim();
                  const message = `OpenCode сервер завершился (код ${code ?? signal ?? 'unknown'})${detail ? `: ${detail.slice(-500)}` : ''}`;
                  errorText = errorText ?? message;
                  emit({ type: 'error', content: message });
                  complete();
                }
              });
            },
          );

          baseUrl = serverInfo.url.replace(/\/+$/, '');
          authHeader = `Basic ${Buffer.from(`opencode:${serverInfo.password}`).toString('base64')}`;
          emit({ type: 'step', content: `OpenCode запущен в директории ${cwd}` });

          const sseController = new AbortController();
          sseAbort = sseController;
          const sseResponse = await fetch(`${baseUrl}/api/event`, {
            headers: {
              Authorization: authHeader,
              Accept: 'text/event-stream',
            },
            signal: sseController.signal,
          });
          if (!sseResponse.ok || !sseResponse.body) {
            throw new Error(`Поток событий OpenCode недоступен (${sseResponse.status})`);
          }

          void (async () => {
            const reader = sseResponse.body!.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            let dataLines: string[] = [];
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                let newline = -1;
                while ((newline = buffer.indexOf('\n')) >= 0) {
                  const line = buffer.slice(0, newline).replace(/\r$/, '');
                  buffer = buffer.slice(newline + 1);
                  if (line === '') {
                    if (dataLines.length > 0) {
                      const payload = dataLines.join('\n');
                      dataLines = [];
                      try {
                        handleEvent(JSON.parse(payload) as OpencodeSseEvent);
                      } catch {
                        // ignore malformed event
                      }
                    }
                  } else if (line.startsWith('data:')) {
                    dataLines.push(line.slice(5).trimStart());
                  }
                }
              }
              if (dataLines.length > 0) {
                try {
                  handleEvent(JSON.parse(dataLines.join('\n')) as OpencodeSseEvent);
                } catch {
                  // ignore malformed event
                }
              }
            } catch (error) {
              if (!sseController.signal.aborted && !completed) {
                const message = `Поток событий OpenCode прерван: ${error instanceof Error ? error.message : String(error)}`;
                errorText = errorText ?? message;
                emit({ type: 'error', content: message });
                complete();
              }
            }
          })();

          // OpenCode навсегда привязывает сессию к каталогу, в котором она создана:
          // POST /api/session с существующим id игнорирует новый location.directory,
          // и shell/файловые инструменты остаются в старом каталоге (например, в
          // основном проекте вместо worktree). Поэтому проверяем фактический
          // location.directory и при расхождении переносим сессию в cwd прогона
          // (POST /api/session/:id/move), сохраняя историю диалога. Если перенести
          // не удалось — создаём новую сессию OpenCode без id.
          const requestedSessionId = options.sessionId ?? null;
          let reusableSessionId: string | null = requestedSessionId;
          let previousSessionDirectory: string | null = null;
          let sessionAction: 'created' | 'reused' | 'moved' | 'recreated' = requestedSessionId
            ? 'reused'
            : 'created';
          let sessionDiagnosticReason: string | null = null;

          const emitSessionDiagnostic = (
            stage: string,
            targetSessionId: string | null,
            actualDirectory: string | null,
          ) => {
            emit({
              type: 'diagnostic',
              content:
                `OpenCode cwd: запрошен ${cwd}; worker.cwd=${process.cwd()}; ` +
                `PWD=${process.env.PWD ?? '—'}; INIT_CWD=${process.env.INIT_CWD ?? '—'}; ` +
                `сессия=${targetSessionId ?? '—'}; ` +
                `location.directory=${actualDirectory ?? '—'}; действие=${sessionAction}` +
                `${sessionDiagnosticReason ? ` (${sessionDiagnosticReason})` : ''}`,
              details: {
                stage,
                requestedCwd: cwd,
                workerCwd: process.cwd(),
                envPwd: process.env.PWD ?? null,
                envInitCwd: process.env.INIT_CWD ?? null,
                requestedSessionId,
                sessionId: targetSessionId,
                previousSessionDirectory,
                sessionDirectory: actualDirectory,
                action: sessionAction,
                reason: sessionDiagnosticReason,
              },
            });
          };

          if (requestedSessionId) {
            try {
              const existingResponse = await apiRequest(
                `/api/session/${encodeURIComponent(requestedSessionId)}`,
                'GET',
                undefined,
                10000,
              );
              previousSessionDirectory = extractOpencodeSessionDirectory(existingResponse);
              if (!isSameSessionDirectory(previousSessionDirectory, cwd)) {
                try {
                  await apiRequest(
                    `/api/session/${encodeURIComponent(requestedSessionId)}/move`,
                    'POST',
                    { directory: cwd },
                    10000,
                  );
                  const movedResponse = await apiRequest(
                    `/api/session/${encodeURIComponent(requestedSessionId)}`,
                    'GET',
                    undefined,
                    10000,
                  );
                  const movedDirectory = extractOpencodeSessionDirectory(movedResponse);
                  if (isSameSessionDirectory(movedDirectory, cwd)) {
                    sessionAction = 'moved';
                  } else {
                    reusableSessionId = null;
                    sessionAction = 'recreated';
                    sessionDiagnosticReason = `перенос сессии не подтверждён: location.directory=${movedDirectory ?? '—'}`;
                  }
                } catch (error) {
                  reusableSessionId = null;
                  sessionAction = 'recreated';
                  sessionDiagnosticReason = `не удалось перенести сессию: ${error instanceof Error ? error.message : String(error)}`;
                }
              }
            } catch (error) {
              reusableSessionId = null;
              sessionAction = 'recreated';
              sessionDiagnosticReason = `не удалось прочитать сессию OpenCode: ${error instanceof Error ? error.message : String(error)}`;
            }
          }

          const sessionBody: Record<string, unknown> = { location: { directory: cwd } };
          if (reusableSessionId) sessionBody.id = reusableSessionId;
          if (modelRef) sessionBody.model = modelRef;
          sessionBody.agent = agent;
          const created = (await apiRequest('/api/session', 'POST', sessionBody)) as Record<
            string,
            any
          > | null;
          const createdData = (created?.data ?? created) as Record<string, any> | null;
          const createdSessionId =
            createdData && typeof createdData.id === 'string' ? createdData.id : null;
          if (!createdSessionId) throw new Error('OpenCode не вернул идентификатор сессии');
          const actualSessionDirectory = extractOpencodeSessionDirectory(created);
          if (actualSessionDirectory && !isSameSessionDirectory(actualSessionDirectory, cwd)) {
            sessionDiagnosticReason = `OpenCode открыл сессию в чужом каталоге: ${actualSessionDirectory}`;
            emitSessionDiagnostic('session-ready', createdSessionId, actualSessionDirectory);
            throw new Error(
              `OpenCode открыл сессию в каталоге ${actualSessionDirectory} вместо ${cwd} — прогон остановлен, чтобы не менять файлы не в том каталоге`,
            );
          }
          emitSessionDiagnostic('session-ready', createdSessionId, actualSessionDirectory);
          if (createdSessionId !== sessionId) {
            sessionId = createdSessionId;
            options.onSessionId?.(createdSessionId);
          }

          const sessionPath = `/api/session/${encodeURIComponent(createdSessionId)}`;
          if (modelRef) {
            await apiRequest(`${sessionPath}/model`, 'POST', { model: modelRef });
          }
          await apiRequest(`${sessionPath}/agent`, 'POST', { agent });
          // Правила безопасного/RO режима применяются к сессии на каждый прогон:
          // так переключатели работают и для уже созданных сессий OpenCode.
          await apiRequest(sessionPath, 'PATCH', {
            permissions: sessionPermissions,
          });

          options.onReady?.({ replyForm, cancelForm, interrupt });
          if (completed || userInterruptRequested) {
            if (userInterruptRequested) interrupted = true;
            await donePromise;
            return;
          }
          promptStarted = true;
          runStartedAtMs = Date.now();
          emit({
            type: 'runStarted',
            content: 'Harness начал выполнение',
            startedAt: runStartedAtMs,
          });
          const promptBody: Record<string, unknown> = { text: prompt };
          if (options.files && options.files.length > 0) {
            promptBody.files = options.files;
          }
          await apiRequest(`${sessionPath}/prompt`, 'POST', promptBody);
          await donePromise;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.resetAuthSyncOnError(error);
          if (!errorText && !interrupted) errorText = message;
          if (!interrupted) emit({ type: 'error', content: message });
        } finally {
          try {
            if (contextRefreshPromise) await contextRefreshPromise;
            const latestContext = await readContextUsage();
            if (latestContext) contextUsage = latestContext;
          } catch {
            // снимок контекста не критичен для сохранения ответа
          }
          if (sessionId && baseUrl && authHeader) {
            try {
              const sessionResponse = await apiRequest(
                `/api/session/${encodeURIComponent(sessionId)}`,
                'GET',
                undefined,
                5000,
              );
              const sessionData =
                sessionResponse && typeof sessionResponse === 'object'
                  ? ((sessionResponse as Record<string, any>).data ?? sessionResponse)
                  : null;
              if (sessionData && typeof sessionData === 'object') {
                applySessionTitle((sessionData as Record<string, any>).title);
              }
            } catch {
              // название сессии не критично для сохранения ответа
            }
          }
          cleanup();
          await fs.rm(runConfigDir, { recursive: true, force: true }).catch(() => undefined);
          if (beforeManifest) {
            try {
              const afterManifest = await this.collectProjectManifest(cwd);
              files = this.diffProjectManifests(beforeManifest, afterManifest);
            } catch {
              files = [];
            }
          }
          if (!doneEmitted) {
            doneEmitted = true;
            emit({ type: 'done', content: 'OpenCode завершён' });
          }
          if (!resultResolved) {
            resultResolved = true;
            if (runFinishedAtMs === null) runFinishedAtMs = Date.now();
            resolve({
              text,
              reasoning: getReasoning(),
              sessionId,
              actions,
              timeline,
              usage,
              steps,
              files,
              contextUsage,
              title: sessionTitle,
              startedAt: runStartedAtMs,
              finishedAt: runFinishedAtMs,
              interrupted,
              error: errorText,
            });
          }
        }
      };

      void execute();
    });
  }
}
