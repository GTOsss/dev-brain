import type { OpencodeEvent, OpencodeResult } from './opencode.types';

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
  prompt: string;
  opencodeSessionId: string | null;
  model: string | null;
  config: HarnessRunConfig;
  createdAt: number;
}

export type HarnessLogEvent = OpencodeEvent | { type: 'session'; sessionId: string };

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
