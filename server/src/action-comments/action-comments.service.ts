import { BadGatewayException, BadRequestException, Injectable, Logger } from '@nestjs/common';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import * as path from 'path';
import { HarnessPresetsService } from '../harness/harness-presets.service';
import { OpencodeService } from '../opencode/opencode.service';
import type {
  ActionCommentAssessment,
  ActionCommentEffect,
  ActionCommentSensitivity,
  OpencodeAction,
  OpencodeActionComment,
} from '../opencode/opencode.types';
import { stripNullChars } from '../common/sanitize';

export interface ActionCommentKindConfig {
  enabled?: boolean;
  prompt?: string;
  model?: string;
  maxCommandLength?: number;
}

export interface ActionCommentsConfig {
  enabled?: boolean;
  kinds?: Record<string, ActionCommentKindConfig>;
}

export interface ResolvedCliAction {
  kind: 'cli';
  command: string;
}

export interface CommentActionOptions {
  /** Модель из пресета сессии, если в конфиге комментариев не задана своя. */
  defaultModel?: string | null;
  /** Колбэк для дельт итогового текста ответа (без рассуждений). */
  onDelta?: (delta: string) => void;
}

const SHELL_TOOL_NAMES = new Set([
  'shell',
  'shell_client',
  'bash',
  'sh',
  'zsh',
  'fish',
  'cmd',
  'powershell',
  'pwsh',
  'terminal',
]);

const SHELL_INPUT_KEYS = ['command', 'cmd', 'script'] as const;

const DEFAULT_PROMPT = [
  'Ты объясняешь пользователю, что делает команда терминала.',
  'Кратко и по делу объясни назначение команды, основные аргументы и флаги, а также возможные побочные эффекты.',
  'Не выполняй команду и не предлагай её запускать. Опирайся только на текст команды.',
].join(' ');

const ASSESSMENT_INSTRUCTIONS = [
  'Обязательно начни ответ первой строкой-метаданными строго в формате:',
  '[[risk=N effect=E sensitivity=S]]',
  'где:',
  '- N — целое число от 1 до 10 (оценка опасности: 1 — полностью безопасно, 10 — критично);',
  '- E — ровно одно из: read (только чтение), write (изменяет файлы/систему/состояние), destructive (необратимо удаляет или разрушает);',
  '- S — ровно одно из: none (обычные данные), personal (персональные данные), secret (ключи доступа, пароли, токены, сертификаты, секретные конфиги).',
  'Учитывай, что даже чтение может быть опасным: чтение персональных данных, ключей, токенов и секретов повышает risk и sensitivity.',
  'Со второй строки напиши краткое объяснение в Markdown. Строку-метаданные больше не повторяй.',
].join('\n');

const ASSESSMENT_LINE_RE =
  /^\[\[\s*risk\s*=\s*(\d{1,2})\s+effect\s*=\s*(read|write|destructive)\s+sensitivity\s*=\s*(none|personal|secret)\s*\]\]$/i;

/** Разбирает строку-метаданные оценки действия. Возвращает null, если формат не совпал. */
export function parseAssessmentLine(line: string): ActionCommentAssessment | null {
  const match = ASSESSMENT_LINE_RE.exec(line.trim());
  if (!match) return null;
  const parsedRisk = Number.parseInt(match[1], 10);
  if (!Number.isFinite(parsedRisk)) return null;
  const risk = Math.min(10, Math.max(1, parsedRisk));
  const effect = match[2].toLowerCase() as ActionCommentEffect;
  const sensitivity = match[3].toLowerCase() as ActionCommentSensitivity;
  return { risk, effect, sensitivity };
}

/** Вырезает строку-метаданные из ответа LLM и возвращает текст и оценку. */
export function splitAssessment(raw: string): {
  text: string;
  assessment: ActionCommentAssessment | null;
} {
  const normalized = raw.replace(/\r\n/g, '\n');
  const newlineIndex = normalized.indexOf('\n');
  const firstLine = newlineIndex === -1 ? normalized : normalized.slice(0, newlineIndex);
  const assessment = parseAssessmentLine(firstLine);
  if (!assessment) return { text: normalized.trim(), assessment: null };
  const rest = newlineIndex === -1 ? '' : normalized.slice(newlineIndex + 1);
  return { text: rest.trim(), assessment };
}

const DEFAULT_CONFIG: ActionCommentsConfig = {
  enabled: true,
  kinds: {
    cli: {
      enabled: true,
      prompt: DEFAULT_PROMPT,
      maxCommandLength: 16000,
    },
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseToolInput(input: unknown): {
  record: Record<string, unknown> | null;
  rawText: string | null;
} {
  if (isRecord(input)) return { record: input, rawText: null };
  if (typeof input !== 'string') return { record: null, rawText: null };
  const trimmed = input.trim();
  if (!trimmed) return { record: null, rawText: null };
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed)) return { record: parsed, rawText: null };
    } catch {
      // Во время стриминга JSON может быть ещё неполным.
    }
  }
  return { record: null, rawText: input };
}

function extractShellCommand(
  record: Record<string, unknown> | null,
  rawText: string | null,
): string | null {
  if (record) {
    for (const key of SHELL_INPUT_KEYS) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) return value;
    }
  }
  if (rawText && !/^\s*[{[]/.test(rawText)) return rawText;
  return null;
}

/**
 * Определяет тип действия harness и извлекает CLI-команду.
 * Правила синхронизированы с `web/src/modules/sessions/toolDisplay.ts`.
 */
export function resolveCliAction(action: OpencodeAction): ResolvedCliAction | null {
  const toolName = typeof action.tool === 'string' ? action.tool.trim().toLowerCase() : '';
  const { record, rawText } = parseToolInput(action.input);
  const shellLike =
    SHELL_TOOL_NAMES.has(toolName) ||
    Boolean(
      record &&
        typeof record.command === 'string' &&
        !record.path &&
        !record.filePath &&
        !record.file_path,
    );
  if (!shellLike) return null;
  const command = extractShellCommand(record, rawText);
  if (!command || !command.trim()) return null;
  return { kind: 'cli', command };
}

export function buildActionCommentPrompt(prompt: string, command: string): string {
  const trimmedPrompt = prompt.trim();
  if (trimmedPrompt.includes('{{command}}')) {
    return trimmedPrompt.split('{{command}}').join(command);
  }
  return `${trimmedPrompt}\n\nКоманда:\n${command}`;
}

interface InFlightComment {
  promise: Promise<OpencodeActionComment>;
  listeners: Set<(delta: string) => void>;
}

@Injectable()
export class ActionCommentsService {
  private readonly logger = new Logger(ActionCommentsService.name);
  private readonly configFile: string;
  private readonly inFlight = new Map<string, InFlightComment>();

  constructor(
    private readonly harnessPresets: HarnessPresetsService,
    private readonly opencode: OpencodeService,
  ) {
    this.configFile = path.join(this.harnessPresets.getDataDir(), 'action-comments.json');
  }

  private loadConfig(): ActionCommentsConfig {
    if (!existsSync(this.configFile)) {
      try {
        mkdirSync(path.dirname(this.configFile), { recursive: true });
        writeFileSync(this.configFile, JSON.stringify(DEFAULT_CONFIG, null, 2) + '\n', 'utf8');
      } catch {
        return DEFAULT_CONFIG;
      }
    }

    try {
      const raw = JSON.parse(readFileSync(this.configFile, 'utf8')) as unknown;
      if (!isRecord(raw)) return DEFAULT_CONFIG;
      const kinds: Record<string, ActionCommentKindConfig> = {};
      if (isRecord(raw.kinds)) {
        for (const [key, value] of Object.entries(raw.kinds)) {
          const kind = key.trim().toLowerCase();
          if (!kind) continue;
          if (typeof value === 'string') {
            kinds[kind] = { enabled: true, prompt: value };
            continue;
          }
          if (!isRecord(value)) continue;
          const maxCommandLength =
            typeof value.maxCommandLength === 'number' &&
            Number.isFinite(value.maxCommandLength) &&
            value.maxCommandLength > 0
              ? Math.floor(value.maxCommandLength)
              : undefined;
          kinds[kind] = {
            enabled: value.enabled !== false,
            prompt: typeof value.prompt === 'string' ? value.prompt : undefined,
            model:
              typeof value.model === 'string' && value.model.trim()
                ? value.model.trim()
                : undefined,
            ...(maxCommandLength !== undefined ? { maxCommandLength } : {}),
          };
        }
      }
      return {
        enabled: raw.enabled !== false,
        kinds: isRecord(raw.kinds) ? kinds : DEFAULT_CONFIG.kinds,
      };
    } catch {
      return DEFAULT_CONFIG;
    }
  }

  /**
   * Проверяет, можно ли автоматически запросить комментарий для действия
   * (используется безопасным режимом до запуска подсказки).
   */
  isCommentingEnabled(action: OpencodeAction): boolean {
    const config = this.loadConfig();
    if (config.enabled === false) return false;
    const resolved = resolveCliAction(action);
    if (!resolved) return false;
    const kindConfig = config.kinds?.[resolved.kind];
    if (!kindConfig || kindConfig.enabled === false) return false;
    return Boolean((kindConfig.prompt ?? '').trim());
  }

  /**
   * Запрашивает комментарий к действию. Одинаковые одновременные запросы
   * (безопасный режим и ручной эндпоинт) объединяются по id действия.
   */
  commentAction(
    action: OpencodeAction,
    options: CommentActionOptions = {},
  ): Promise<OpencodeActionComment> {
    const key = action.id?.trim() || `${action.tool}:${JSON.stringify(action.input ?? '')}`;
    const existing = this.inFlight.get(key);
    if (existing) {
      if (options.onDelta) existing.listeners.add(options.onDelta);
      return existing.promise;
    }

    const listeners = new Set<(delta: string) => void>();
    if (options.onDelta) listeners.add(options.onDelta);

    const entry: InFlightComment = {
      promise: Promise.resolve() as unknown as Promise<OpencodeActionComment>,
      listeners,
    };
    const promise = this.runCommentAction(action, {
      ...options,
      onDelta:
        listeners.size > 0
          ? (delta: string) => {
              for (const listener of listeners) listener(delta);
            }
          : undefined,
    });
    entry.promise = promise;
    this.inFlight.set(key, entry);
    const cleanup = () => {
      if (this.inFlight.get(key) === entry) this.inFlight.delete(key);
    };
    void promise.then(cleanup, cleanup);
    return promise;
  }

  private async runCommentAction(
    action: OpencodeAction,
    options: CommentActionOptions = {},
  ): Promise<OpencodeActionComment> {
    const config = this.loadConfig();
    if (config.enabled === false) {
      throw new BadRequestException('LLM-комментарии отключены в конфигурации');
    }

    const resolved = resolveCliAction(action);
    if (!resolved) {
      throw new BadRequestException('LLM-комментарий поддерживается только для CLI-команд');
    }

    const kindConfig = config.kinds?.[resolved.kind];
    if (!kindConfig || kindConfig.enabled === false) {
      throw new BadRequestException('LLM-комментарии для CLI отключены в конфигурации');
    }

    const promptTemplate = (kindConfig.prompt ?? '').trim();
    if (!promptTemplate) {
      throw new BadRequestException('Для CLI-действий не настроен промпт комментария');
    }

    let command = stripNullChars(resolved.command).trim();
    const maxLength = kindConfig.maxCommandLength ?? 16000;
    if (command.length > maxLength) {
      command = command.slice(0, maxLength);
    }

    const prompt = `${buildActionCommentPrompt(promptTemplate, command)}\n\n${ASSESSMENT_INSTRUCTIONS}`;
    const model = kindConfig.model?.trim() || options.defaultModel?.trim() || null;

    let text: string;
    try {
      if (options.onDelta) {
        const onDelta = options.onDelta;
        // Первая строка ответа — метаданные оценки: буферизуем её, чтобы не
        // показывать пользователю и не стримить в подсказку.
        let headerResolved = false;
        let headerBuffer = '';
        const pushDelta = (chunk: string) => {
          if (headerResolved) {
            onDelta(chunk);
            return;
          }
          headerBuffer += chunk;
          const newlineIndex = headerBuffer.indexOf('\n');
          if (newlineIndex === -1) {
            if (headerBuffer.length > 512) {
              headerResolved = true;
              onDelta(headerBuffer);
              headerBuffer = '';
            }
            return;
          }
          headerResolved = true;
          const firstLine = headerBuffer.slice(0, newlineIndex);
          const rest = headerBuffer.slice(newlineIndex + 1);
          headerBuffer = '';
          if (!parseAssessmentLine(firstLine)) onDelta(firstLine + '\n');
          if (rest) onDelta(rest);
        };
        text = await this.opencode.streamText({
          prompt,
          model,
          onDelta: (delta) => {
            const cleanedDelta = stripNullChars(delta);
            if (cleanedDelta) pushDelta(cleanedDelta);
          },
        });
        if (!headerResolved && headerBuffer && !parseAssessmentLine(headerBuffer)) {
          onDelta(headerBuffer);
        }
      } else {
        text = await this.opencode.completeText({ prompt, model });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Не удалось получить LLM-комментарий к действию ${action.id}: ${message}`);
      throw new BadGatewayException(`Не удалось получить комментарий LLM: ${message}`);
    }

    const parsed = splitAssessment(stripNullChars(text));
    if (!parsed.text) {
      throw new BadGatewayException('LLM вернула пустой комментарий');
    }

    return {
      text: parsed.text,
      kind: resolved.kind,
      ...(model ? { model } : {}),
      ...(parsed.assessment ? { assessment: parsed.assessment } : {}),
      createdAt: Date.now(),
    };
  }
}
