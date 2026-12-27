export interface OpencodeAction {
  id: string;
  callId?: string;
  tool: string;
  status: string;
  title?: string;
  input?: unknown;
  output?: string;
  error?: string;
  metadata?: Record<string, unknown>;
  startedAt?: number;
  finishedAt?: number;
}

export interface OpencodeUsage {
  cost: number;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
}

export type OpencodeTimelineSegment =
  | { type: 'reasoning'; content: string }
  | { type: 'text'; content: string }
  | { type: 'action'; actionId: string };

export interface OpencodeResult {
  text: string;
  reasoning: string;
  sessionId: string | null;
  actions: OpencodeAction[];
  timeline: OpencodeTimelineSegment[];
  usage: OpencodeUsage | null;
  steps: number;
  /** Файлы, созданные или изменённые OpenCode в директории проекта. */
  files: string[];
  error?: string;
}

export interface MessageMeta {
  sessionId?: string | null;
  usage?: OpencodeUsage | null;
  steps?: number;
  reasoning?: string | null;
  /** Хронологическая последовательность рассуждений, действий и текста ответа. */
  timeline?: OpencodeTimelineSegment[] | null;
  /** Файлы, созданные или изменённые ассистентом в проекте. */
  files?: string[] | null;
  /** Ошибка прогона, сохранённая вместе с сообщением (чтобы не терять её после F5). */
  error?: string | null;
}

export type OpencodeEvent =
  | { type: 'delta'; content: string }
  | { type: 'reasoning'; content: string }
  | { type: 'status'; content: string }
  | { type: 'tool'; content: string; action: OpencodeAction }
  | { type: 'step'; content: string }
  | { type: 'error'; content: string }
  | { type: 'done'; content: string };

export interface OpencodeRunOptions {
  sessionId?: string | null;
  /** Модель выбранного пресета harness (`provider/model`). */
  model?: string | null;
  onEvent: (event: OpencodeEvent) => void;
  onSessionId?: (sessionId: string) => void;
}
