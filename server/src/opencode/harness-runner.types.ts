import type {
  OpencodeEvent,
  OpencodeFormAnswer,
  OpencodePromptFile,
  OpencodeResult,
} from './opencode.types';

/**
 * Конфигурация OpenCode, которая передаётся detached-процессу запуска,
 * чтобы он мог работать независимо от NestJS-сервера.
 */
export interface HarnessRunConfig {
  dataDir: string;
  opencodeBin?: string;
  opencodeMcp?: string;
  opencodeAgent?: string;
  opencodeModel?: string;
}

export interface HarnessJob {
  runId: string;
  /** Идентификатор AI-сессии в Postgres приложения (UUID). */
  sessionId: string;
  /** Заранее выделенный id сообщения ассистента для идемпотентной записи. */
  assistantMessageId: string;
  projectPath: string;
  /**
   * Корень основного проекта (для `.dev-brain/harness-instructions.md`); для
   * worktree-прогона `projectPath` указывает на worktree, а `projectRoot` — на
   * основную папку. Сохраняется в `job.json` для восстановления после рестарта.
   */
  projectRoot?: string;
  prompt: string;
  opencodeSessionId: string | null;
  model: string | null;
  /** Безопасный режим: действия harness выполняются только после апрува пользователя. */
  safeMode?: boolean;
  /** Вложения сообщения (абсолютные file:-URL + имена) для OpenCode `files`. */
  files?: OpencodePromptFile[];
  /** Режим только чтения (RO): harness не может менять файлы и запускать команды. */
  roMode?: boolean;
  config: HarnessRunConfig;
  createdAt: number;
  /** Момент отправки сообщения пользователем (unix ms) — для таймера прогона. */
  sentAt?: number | null;
}

export type HarnessLogEvent = OpencodeEvent | { type: 'session'; sessionId: string };

/** Команда сервера detached-воркеру (ответ или отмена вопроса OpenCode). */
export type HarnessControlRequest =
  | {
      id: string;
      type: 'form-reply';
      formId: string;
      answer: OpencodeFormAnswer;
    }
  | {
      id: string;
      type: 'form-cancel';
      formId: string;
      message?: string;
    }
  | {
      id: string;
      type: 'permission-reply';
      requestId: string;
      decision: 'once' | 'reject';
      message?: string;
    }
  | {
      id: string;
      type: 'stop';
    };

export type HarnessControlPayload =
  | Omit<Extract<HarnessControlRequest, { type: 'form-reply' }>, 'id'>
  | Omit<Extract<HarnessControlRequest, { type: 'form-cancel' }>, 'id'>
  | Omit<Extract<HarnessControlRequest, { type: 'permission-reply' }>, 'id'>
  | Omit<Extract<HarnessControlRequest, { type: 'stop' }>, 'id'>;

export interface HarnessLogRecord {
  seq: number;
  ts: number;
  event: HarnessLogEvent;
}

/** Мутабельное состояние прогона, которое воркер обновляет по ходу работы. */
export interface HarnessRunState {
  opencodeSessionId: string | null;
  updatedAt: number;
}

export type HarnessFollowHandlers = {
  onEvent: (event: OpencodeEvent) => void | Promise<void>;
  onSessionId: (sessionId: string) => void | Promise<void>;
};

export type HarnessRunResult = OpencodeResult;
