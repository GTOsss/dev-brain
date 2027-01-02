import type { SessionAttachmentMeta } from '../sessions/session-attachment.rules';

/** Вложение, передаваемое OpenCode в теле `POST /api/session/:id/prompt`. */
export interface OpencodePromptFile {
  /** Абсолютный `file:` URL (или `data:`/`media:`-ссылка) на машине сервера. */
  uri: string;
  name?: string;
  description?: string;
  mention?: boolean;
}

export type ActionCommentEffect = 'read' | 'write' | 'destructive';
export type ActionCommentSensitivity = 'none' | 'personal' | 'secret';

/** Структурная оценка действия из ответа LLM (для чипов в карточке подтверждения). */
export interface ActionCommentAssessment {
  /** Опасность действия по 10-балльной шкале: 1 — безопасно, 10 — критично. */
  risk: number;
  /** Характер действия: чтение, изменение системы или разрушительное действие. */
  effect: ActionCommentEffect;
  /** Чувствительность затрагиваемых данных. */
  sensitivity: ActionCommentSensitivity;
}

export interface OpencodeActionComment {
  text: string;
  kind: string;
  model?: string;
  createdAt: number;
  assessment?: ActionCommentAssessment;
}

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
  /** Пояснение LLM к действию harness, привязанное к самому действию. */
  comment?: OpencodeActionComment | null;
}

/** Запрос OpenCode на разрешение действия (событие `permission.asked`). */
export interface OpencodePermissionRequest {
  id: string;
  sessionID: string;
  action: string;
  resources: string[];
  save?: string[];
  metadata?: Record<string, unknown>;
  source?: {
    type?: string;
    messageID?: string;
    id?: string;
  };
  message?: string;
}

export interface OpencodePermissionReply {
  decision: 'once' | 'reject';
  message?: string;
}

/** Ожидающий подтверждения пользователя действие в безопасном режиме. */
export interface OpencodePendingPermission {
  request: OpencodePermissionRequest;
  action: OpencodeAction | null;
  hint: string;
  hintAssessment?: ActionCommentAssessment | null;
  hintLoading: boolean;
  hintError: string | null;
}

export interface OpencodeUsage {
  cost: number;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
}

/** Снимок заполненности контекстного окна OpenCode-сессии. */
export interface OpencodeContextUsage {
  /** Размер контекстного окна модели в токенах (0 — неизвестен). */
  contextWindow: number;
  /** Сколько токенов занято в активном контексте. */
  usedTokens: number;
  /** Доля использованного контекста, 0..100 (null — окно неизвестно). */
  percent: number | null;
  /** Модель, для которой посчитан контекст (`provider/model`). */
  model?: string | null;
  /** Время снимка (unix ms). */
  updatedAt: number;
}

export interface OpencodeFormOption {
  value: string;
  label: string;
  description?: string;
}

export interface OpencodeFormWhen {
  key: string;
  op: 'eq' | 'neq';
  value: string | number | boolean;
}

export type OpencodeFormFieldType =
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'multiselect'
  | 'external';

export type OpencodeFormValue = string | number | boolean | string[];

export interface OpencodeFormField {
  key: string;
  type: OpencodeFormFieldType;
  title?: string;
  description?: string;
  required?: boolean;
  hidden?: boolean;
  when?: OpencodeFormWhen[];
  format?: string;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  placeholder?: string;
  default?: OpencodeFormValue;
  options?: OpencodeFormOption[];
  custom?: boolean;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  url?: string;
}

/** Вопрос harness к пользователю (событие OpenCode `form.created`). */
export interface OpencodeForm {
  id: string;
  sessionID: string;
  title: string;
  metadata?: Record<string, unknown>;
  fields: OpencodeFormField[];
}

export type OpencodeFormAnswer = Record<string, OpencodeFormValue>;

export interface MessageFormAnswerValue {
  value: string | number | boolean;
  label: string;
  description?: string;
}

export interface MessageFormAnswerItem {
  key: string;
  title?: string;
  description?: string;
  values: MessageFormAnswerValue[];
}

/** Структурированные ответы пользователя на вопрос harness (для истории чата). */
export interface MessageFormAnswers {
  formId: string;
  title: string;
  items: MessageFormAnswerItem[];
}

export type OpencodeTimelineSegment =
  | { type: 'reasoning'; content: string }
  | { type: 'text'; content: string }
  | { type: 'action'; actionId: string };

/**
 * Метки времени прогона harness (unix ms, настенные часы):
 * отправка сообщения пользователем, фактический старт выполнения (промпт в OpenCode)
 * и завершение прогона. Недоступные метки — `null`, чтобы таймер не показывал ложные данные.
 */
export interface SessionRunTiming {
  sentAt: number | null;
  startedAt: number | null;
  finishedAt?: number | null;
}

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
  /** Снимок заполненности контекстного окна после прогона. */
  contextUsage?: OpencodeContextUsage | null;
  /** Короткое название сессии, сгенерированное OpenCode (`session.renamed`/`GET /api/session/:id`). */
  title?: string | null;
  /** Фактический старт выполнения harness — момент отправки промпта в OpenCode (unix ms). */
  startedAt?: number | null;
  /** Момент завершения прогона (unix ms). */
  finishedAt?: number | null;
  /** Прогон прерван пользователем (Stop/interrupt). */
  interrupted?: boolean;
  error?: string;
}

export interface MessageMeta {
  sessionId?: string | null;
  usage?: OpencodeUsage | null;
  steps?: number;
  /** Снимок заполненности контекстного окна OpenCode-сессии. */
  contextUsage?: OpencodeContextUsage | null;
  /** Ответ был остановлен пользователем через кнопку Stop. */
  interrupted?: boolean | null;
  reasoning?: string | null;
  /** Хронологическая последовательность рассуждений, действий и текста ответа. */
  timeline?: OpencodeTimelineSegment[] | null;
  /** Файлы, созданные или изменённые ассистентом в проекте. */
  files?: string[] | null;
  /** Ответы пользователя на вопрос harness, оформленные как исходящее сообщение. */
  formAnswers?: MessageFormAnswers | null;
  /** Ошибка прогона, сохранённая вместе с сообщением (чтобы не терять её после F5). */
  error?: string | null;
  /**
   * Ответ не был сохранён штатно (прогон/воркер потерян) и восстановлен из
   * собственного хранилища OpenCode (`opencode session export`).
   */
  recoveredFrom?: 'opencode' | null;
  /** Прогон потерян: ответ harness не получен и не восстановлен. */
  lost?: boolean | null;
  /** Вложения пользовательского сообщения (файлы лежат в DATA_DIR/session-attachments). */
  attachments?: SessionAttachmentMeta[] | null;
  /** Метки времени прогона harness для таймера в тулбаре сессии. */
  runTiming?: SessionRunTiming | null;
}

/** Ответ ассистента, восстановленный из `opencode session export`. */
export interface OpencodeRecoveredAnswer {
  sessionId: string | null;
  text: string;
  reasoning: string;
  actions: OpencodeAction[];
  timeline: OpencodeTimelineSegment[];
  /** Метки времени из экспорта OpenCode (насколько известны). */
  startedAt?: number | null;
  finishedAt?: number | null;
}

export type OpencodeEvent =
  | { type: 'delta'; content: string }
  | { type: 'reasoning'; content: string }
  | { type: 'status'; content: string }
  | { type: 'runStarted'; content: string; startedAt: number }
  | { type: 'context'; content: string; context: OpencodeContextUsage }
  | { type: 'tool'; content: string; action: OpencodeAction }
  | { type: 'step'; content: string }
  | { type: 'title'; content: string; title: string }
  | { type: 'form'; content: string; form: OpencodeForm }
  | {
      type: 'formSettled';
      content: string;
      formId: string;
      status: 'answered' | 'cancelled';
      answer?: OpencodeFormAnswer;
      message?: string;
    }
  | { type: 'formError'; content: string; formId: string }
  | { type: 'permission'; content: string; permission: OpencodePermissionRequest }
  | {
      type: 'permissionSettled';
      content: string;
      requestId: string;
      decision?: string;
    }
  | { type: 'error'; content: string }
  | { type: 'done'; content: string }
  | { type: 'diagnostic'; content: string; details?: Record<string, unknown> };

/** Управление ожидающими формами OpenCode во время выполнения прогона. */
export interface OpencodeFormControls {
  replyForm: (formId: string, answer: OpencodeFormAnswer) => Promise<void>;
  cancelForm: (formId: string, message?: string) => Promise<void>;
  /** Прервать текущий шаг OpenCode (`POST /api/session/:id/interrupt`). */
  interrupt: () => Promise<void>;
}

export interface OpencodeRunOptions {
  sessionId?: string | null;
  /** Id AI-сессии приложения (для CLI `dev-brain`). */
  appSessionId?: string | null;
  /** Базовый URL API Dev Brain для CLI harness-агента. */
  cliApiUrl?: string | null;
  /** Краткоживущий JWT пользователя для CLI harness-агента. */
  cliToken?: string | null;
  /** Модель выбранного пресета harness (`provider/model`). */
  model?: string | null;
  /** Безопасный режим: каждое действие harness требует подтверждения пользователя. */
  safeMode?: boolean;
  /** Вложения сообщения — передаются в OpenCode отдельным полем `files`. */
  files?: OpencodePromptFile[];
  /** Режим только чтения (RO): прогон идёт с RO-агентом и запретами мутаций. */
  roMode?: boolean;
  /**
   * Корень основного проекта: из `.dev-brain/harness-instructions.md` берутся
   * пользовательские инструкции harness (для worktree-прогона — основной каталог,
   * а не каталог worktree, куда `.dev-brain/` не попадает).
   */
  projectRoot?: string | null;
  onEvent: (event: OpencodeEvent) => void;
  onSessionId?: (sessionId: string) => void;
  /** Вызывается, когда становится доступно управление формами запущенной сессии. */
  onReady?: (controls: OpencodeFormControls) => void;
  /**
   * Запрос решения пользователя по действию в безопасном режиме.
   * Если не задан, запросы разрешения автоматически отклоняются.
   */
  onPermissionRequest?: (request: OpencodePermissionRequest) => Promise<OpencodePermissionReply>;
}
