import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { existsSync } from 'fs';
import { promises as fs } from 'fs';
import * as path from 'path';
import { HarnessPresetsService } from '../harness/harness-presets.service';
import type { OpencodeFormAnswer, OpencodePromptFile, OpencodeResult } from './opencode.types';
import type {
  HarnessControlPayload,
  HarnessFollowHandlers,
  HarnessJob,
  HarnessLogEvent,
  HarnessLogRecord,
  HarnessRunConfig,
  HarnessRunState,
} from './harness-runner.types';

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const PID_WAIT_TIMEOUT_MS = 20000;
const POLL_INTERVAL_MS = 120;

/**
 * Управляет detached-прогонами OpenCode.
 *
 * Каждый прогон живёт в отдельном процессе (см. harness-worker.ts), который
 * не является частью дерева процессов NestJS-сервера. Состояние прогона
 * хранится на диске в `<DATA_DIR>/opencode/_runs/<sessionId>/`:
 *   job.json      — задание (промпт, проект, модель, id сообщения);
 *   worker.pid    — pid detached-процесса;
 *   events.jsonl  — поток событий OpenCode (дописывается построчно);
 *   result.json   — итоговый OpencodeResult (пишется атомарно).
 *
 * Благодаря этому перезапуск NestJS-сервера не прерывает генерацию: новый
 * процесс находит незавершённые/несохранённые прогоны и «догоняет» их.
 */
@Injectable()
export class HarnessRunnerService {
  constructor(
    private readonly config: ConfigService,
    private readonly harnessPresets: HarnessPresetsService,
  ) {}

  private get runsDir() {
    return path.join(this.harnessPresets.getDataDir(), 'opencode', '_runs');
  }

  private get historyDir() {
    return path.join(this.harnessPresets.getDataDir(), 'opencode', '_history');
  }

  private runDirName(sessionId: string) {
    return sessionId.replace(/[^a-zA-Z0-9._-]/g, '_');
  }

  private runDir(sessionId: string) {
    return path.join(this.runsDir, this.runDirName(sessionId));
  }

  private buildConfig(): HarnessRunConfig {
    return {
      dataDir: this.harnessPresets.getDataDir(),
      opencodeBin: this.config.get<string>('OPENCODE_BIN'),
      opencodeMcp: this.config.get<string>('OPENCODE_MCP'),
      opencodeAgent: this.config.get<string>('OPENCODE_AGENT'),
      opencodeModel: this.config.get<string>('OPENCODE_MODEL'),
    };
  }

  /** Создаёт задание и запускает для него отдельный detached-процесс. */
  async startRun(input: {
    runId: string;
    sessionId: string;
    assistantMessageId: string;
    projectPath: string;
    /** Корень основного проекта (`.dev-brain/`), для worktree — основная папка. */
    projectRoot?: string | null;
    prompt: string;
    opencodeSessionId: string | null;
    model: string | null;
    safeMode?: boolean;
    /** Вложения сообщения для OpenCode `files` (абсолютные file:-URL + имена). */
    files?: OpencodePromptFile[];
    roMode?: boolean;
    /** JWT пользователя для CLI `dev-brain` внутри harness-агента. */
    cliToken?: string | null;
    /** Базовый URL API для CLI `dev-brain`. */
    cliApiUrl?: string | null;
    /** Момент отправки сообщения пользователем (unix ms) — для таймера прогона. */
    sentAt?: number | null;
  }): Promise<HarnessJob> {
    const dir = this.runDir(input.sessionId);
    // Не удаляем молча незавершённый/предыдущий прогон: сохраняем его след в архиве.
    await this.archiveRun(input.sessionId).catch(() => undefined);
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });

    const job: HarnessJob = {
      runId: input.runId,
      sessionId: input.sessionId,
      assistantMessageId: input.assistantMessageId,
      projectPath: input.projectPath,
      projectRoot: input.projectRoot ?? input.projectPath,
      prompt: input.prompt,
      opencodeSessionId: input.opencodeSessionId,
      model: input.model,
      safeMode: input.safeMode === true,
      roMode: input.roMode === true,
      ...(input.files && input.files.length > 0 ? { files: input.files } : {}),
      config: this.buildConfig(),
      createdAt: Date.now(),
      ...(typeof input.sentAt === 'number' && Number.isFinite(input.sentAt)
        ? { sentAt: input.sentAt }
        : {}),
    };

    const jobPath = path.join(dir, 'job.json');
    await fs.writeFile(jobPath, JSON.stringify(job, null, 2), 'utf8');

    const launcherPath = path.join(__dirname, 'harness-launcher.js');
    const workerPath = path.join(__dirname, 'harness-worker.js');
    const spawnCwd =
      input.projectPath && existsSync(input.projectPath)
        ? path.resolve(input.projectPath)
        : process.cwd();
    try {
      const child = spawn(process.execPath, [launcherPath, workerPath, jobPath], {
        cwd: spawnCwd,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: {
          ...process.env,
          PWD: spawnCwd,
          INIT_CWD: spawnCwd,
          ...(input.cliToken ? { DEV_BRAIN_TOKEN: input.cliToken } : {}),
          ...(input.cliApiUrl ? { DEV_BRAIN_API_URL: input.cliApiUrl } : {}),
        },
      });
      child.unref();
    } catch (error) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }

    return job;
  }

  async getJob(sessionId: string): Promise<HarnessJob | null> {
    try {
      const raw = await fs.readFile(path.join(this.runDir(sessionId), 'job.json'), 'utf8');
      return JSON.parse(raw) as HarnessJob;
    } catch {
      return null;
    }
  }

  /** Читает мутабельное состояние прогона (создаётся воркером сразу после создания сессии OpenCode). */
  async getRunState(sessionId: string): Promise<HarnessRunState | null> {
    try {
      const raw = await fs.readFile(path.join(this.runDir(sessionId), 'state.json'), 'utf8');
      const parsed = JSON.parse(raw) as Partial<HarnessRunState>;
      return {
        opencodeSessionId:
          typeof parsed.opencodeSessionId === 'string' ? parsed.opencodeSessionId : null,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
      };
    } catch {
      return null;
    }
  }

  /** Список сессий, для которых на диске остался незавершённый/несохранённый прогон. */
  async listPendingSessions(): Promise<string[]> {
    let entries;
    try {
      entries = await fs.readdir(this.runsDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const result: string[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const job = await this.getJob(entry.name);
      if (job?.sessionId) result.push(job.sessionId);
    }
    return result;
  }

  /**
   * Копирует артефакты активного прогона (job/state/result/events) в
   * `<DATA_DIR>/opencode/_history/<sessionId>/<runId>/`, чтобы после очистки
   * рабочего каталога оставался след прогона для разбора и восстановления.
   */
  async archiveRun(sessionId: string): Promise<string | null> {
    const dir = this.runDir(sessionId);
    let entries: string[];
    try {
      entries = await fs.readdir(dir);
    } catch {
      return null;
    }
    if (entries.length === 0) return null;
    const job = await this.getJob(sessionId);
    const runId = job?.runId ?? `unknown-${Date.now()}`;
    const target = path.join(this.historyDir, this.runDirName(sessionId), runId);
    try {
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.cp(dir, target, { recursive: true, force: true });
      return target;
    } catch {
      return null;
    }
  }

  /** Архивирует прогон и удаляет рабочий каталог `_runs/<sessionId>`. */
  async cleanupRun(sessionId: string): Promise<void> {
    await this.archiveRun(sessionId).catch(() => null);
    await fs.rm(this.runDir(sessionId), { recursive: true, force: true });
  }

  /**
   * Ждёт, пока gateway завершит `cleanupRun` и удалит рабочий каталог
   * `_runs/<sessionId>` (после остановки прогона перед удалением чата), чтобы
   * его архивирование не воссоздало `_history/<sessionId>` после нашей очистки.
   */
  async waitForRunArtifactsCleanup(sessionId: string, timeoutMs = 3000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      let exists = false;
      try {
        await fs.access(this.runDir(sessionId));
        exists = true;
      } catch {
        exists = false;
      }
      if (!exists || Date.now() >= deadline) return;
      await sleep(50);
    }
  }

  /**
   * Best-effort удаляет артефакты всех прогонов сессии: рабочий каталог
   * `_runs/<sessionId>` и архив `_history/<sessionId>` (без архивирования).
   * Используется при удалении чата — ошибки не должны мешать удалению.
   */
  async deleteSessionArtifacts(sessionId: string): Promise<void> {
    const name = this.runDirName(sessionId);
    await Promise.all([
      fs.rm(path.join(this.runsDir, name), { recursive: true, force: true }).catch(() => undefined),
      fs
        .rm(path.join(this.historyDir, name), { recursive: true, force: true })
        .catch(() => undefined),
    ]);
  }

  /** Читает сохранённый в архиве результат прогона (если он там есть). */
  async readArchivedResult(
    sessionId: string,
    runId: string,
  ): Promise<OpencodeResult | null> {
    try {
      const raw = await fs.readFile(
        path.join(this.historyDir, this.runDirName(sessionId), runId, 'result.json'),
        'utf8',
      );
      return JSON.parse(raw) as OpencodeResult;
    } catch {
      return null;
    }
  }

  private controlDir(sessionId: string) {
    return path.join(this.runDir(sessionId), 'control');
  }

  /** Кладёт команду воркеру в очередь (файл появляется атомарно через rename). */
  private async writeControl(
    sessionId: string,
    request: HarnessControlPayload,
  ): Promise<void> {
    const job = await this.getJob(sessionId);
    if (!job) throw new Error('Активный прогон сессии не найден');
    const dir = this.controlDir(sessionId);
    await fs.mkdir(dir, { recursive: true });
    const id = `${Date.now().toString().padStart(13, '0')}-${randomUUID()}`;
    const tmpPath = path.join(dir, `.${id}.tmp`);
    const finalPath = path.join(dir, `${id}.json`);
    await fs.writeFile(tmpPath, JSON.stringify({ id, ...request }), 'utf8');
    await fs.rename(tmpPath, finalPath);
  }

  async replyForm(
    sessionId: string,
    formId: string,
    answer: OpencodeFormAnswer,
  ): Promise<void> {
    await this.writeControl(sessionId, { type: 'form-reply', formId, answer });
  }

  async cancelForm(sessionId: string, formId: string, message?: string): Promise<void> {
    await this.writeControl(sessionId, {
      type: 'form-cancel',
      formId,
      ...(message ? { message } : {}),
    });
  }

  async replyPermission(
    sessionId: string,
    requestId: string,
    decision: 'once' | 'reject',
    message?: string,
  ): Promise<void> {
    await this.writeControl(sessionId, {
      type: 'permission-reply',
      requestId,
      decision,
      ...(message ? { message } : {}),
    });
  }

  /** Просит воркер прервать текущий шаг OpenCode (Stop). */
  async stopRun(sessionId: string): Promise<void> {
    await this.writeControl(sessionId, { type: 'stop' });
  }

  /**
   * Читает events.jsonl и ждёт result.json, транслируя события в handlers.
   * Возвращает итог прогона или null, если процесс завершился без результата
   * (например, был убит извне).
   */
  async followRun(
    sessionId: string,
    handlers: HarnessFollowHandlers,
  ): Promise<OpencodeResult | null> {
    const dir = this.runDir(sessionId);
    const eventsPath = path.join(dir, 'events.jsonl');
    const resultPath = path.join(dir, 'result.json');
    const pidPath = path.join(dir, 'worker.pid');

    const job = await this.getJob(sessionId);
    const createdAt = job?.createdAt ?? Date.now();
    let processedLines = 0;

    const drain = async (final = false) => {
      let text: string;
      try {
        text = await fs.readFile(eventsPath, 'utf8');
      } catch {
        return;
      }
      const lines = text.split('\n');
      // В обычном режиме последняя незавершённая строка может ещё дописываться;
      // когда результат уже готов (final=true), дочитываем и её.
      const complete = text.endsWith('\n')
        ? lines.slice(0, -1)
        : final
          ? lines
          : lines.slice(0, -1);
      for (let i = processedLines; i < complete.length; i += 1) {
        const line = complete[i].trim();
        if (!line) continue;
        try {
          const record = JSON.parse(line) as HarnessLogRecord;
          const event = record.event as HarnessLogEvent;
          if (event.type === 'session') {
            await handlers.onSessionId(event.sessionId);
          } else {
            await handlers.onEvent(event);
          }
        } catch {
          // ignore malformed line
        }
      }
      processedLines = complete.length;
    };

    const tryReadResult = async (): Promise<OpencodeResult | null | undefined> => {
      try {
        const raw = await fs.readFile(resultPath, 'utf8');
        const parsed = JSON.parse(raw) as OpencodeResult;
        return parsed;
      } catch {
        return undefined;
      }
    };

    for (;;) {
      await drain();

      const ready = await tryReadResult();
      if (ready !== undefined) {
        await drain(true);
        return ready;
      }

      let pid: number | null = null;
      try {
        const raw = (await fs.readFile(pidPath, 'utf8')).trim();
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed > 0) pid = parsed;
      } catch {
        pid = null;
      }

      if (pid !== null) {
        if (!isPidAlive(pid)) {
          // Даём шанс дочитать result, который мог появиться в последний момент.
          await drain(true);
          const finalResult = await tryReadResult();
          if (finalResult !== undefined) return finalResult;
          return null;
        }
      } else if (Date.now() - createdAt > PID_WAIT_TIMEOUT_MS) {
        await drain(true);
        const finalResult = await tryReadResult();
        if (finalResult !== undefined) return finalResult;
        return null;
      }

      await sleep(POLL_INTERVAL_MS);
    }
  }
}
