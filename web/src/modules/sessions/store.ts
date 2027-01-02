import { create } from 'zustand';
import { io, Socket } from 'socket.io-client';
import { api, ApiError } from '@/shared/api/client';
import { getApiOrigin, isDesktopRuntime } from '@/shared/api/config';
import { hasSessionDraft, removeSessionDraft } from './drafts';
import {
  clearRunNotifications,
  normalizeRunOutcome,
  pushRunFinishedNotification,
} from '@/modules/notifications/store';
import type {
  ActionCommentAssessment,
  HarnessPreset,
  HarnessPresetsResponse,
  Message,
  MessageAction,
  MessageActionComment,
  MessageTimelineSegment,
  OpencodeContextUsage,
  OpencodeForm,
  OpencodeFormAnswer,
  Session,
  SessionAttachmentMeta,
  SessionOrigin,
  SessionPermission,
  SessionRunTiming,
  SessionWorktree,
  SessionWorktreeMergeResult,
  WorktreeConflictFileDetails,
  WorktreeConflictSide,
  WorktreeConflictSummary,
  WorktreeMergeStatus,
} from '@/shared/types';

let socket: Socket | null = null;
/** Сессия, открытый чат которой пользователь реально видит на экране прямо сейчас. */
let visibleSessionId: string | null = null;
const markReadInFlight = new Set<string>();
/** Запрос создания сессии в полёте — защита от дубликатов при быстрых повторных нажатиях. */
let createSessionRequest: { projectId: string } | null = null;

function emitSessionVisibility(currentSocket: Socket | null) {
  if (!currentSocket?.connected) return;
  currentSocket.emit('session:visibility', {
    sessionId: visibleSessionId,
    visible: Boolean(visibleSessionId),
  });
}

const CONNECTION_LOST_ERROR = 'Соединение с сервером потеряно. Переподключение…';
const CONNECTION_FAILED_ERROR = 'Не удалось подключиться к серверу AI-сессий';

export type ConnectionState = 'connected' | 'reconnecting' | 'offline';

export type ActionErrorScope = 'merge' | 'worktree' | 'send' | 'session' | 'runtime' | 'other';

export interface ActionError {
  scope: ActionErrorScope;
  sessionId?: string;
  code?: string | null;
  message: string;
  details?: unknown;
  jobId?: string | null;
}

function buildActionError(
  error: unknown,
  fallbackMessage: string,
  scope: ActionErrorScope,
  sessionId?: string,
): ActionError {
  const apiError = error instanceof ApiError ? error : null;
  const message =
    error instanceof Error && error.message
      ? error.message
      : typeof error === 'string' && error
        ? error
        : fallbackMessage;
  return {
    scope,
    ...(sessionId ? { sessionId } : {}),
    code: apiError?.code ?? null,
    message,
    details: apiError?.details ?? null,
    jobId: apiError?.jobId ?? null,
  };
}

function isActionErrorFor(
  error: ActionError | null,
  scope: ActionErrorScope,
  sessionId?: string,
): boolean {
  if (!error || error.scope !== scope) return false;
  if (sessionId !== undefined && error.sessionId !== sessionId) return false;
  return true;
}

function withoutActionError(
  error: ActionError | null,
  scope: ActionErrorScope,
  sessionId?: string,
): ActionError | null {
  return isActionErrorFor(error, scope, sessionId) ? null : error;
}

// ---------------------------------------------------------------------------
// Merge worktree: single-flight по сессии и опрос merge-status после сетевых сбоев
// ---------------------------------------------------------------------------

type MergeOutcome = 'merged' | 'conflict' | 'failed' | 'idle' | 'cancelled' | 'pending';

const MERGE_POLL_INTERVAL_MS = 1500;

/** In-flight вызовы mergeWorktree по sessionId (защита от двойного клика/повтора). */
const mergeRequests = new Map<string, Promise<void>>();
/** Активные фоновые опросы merge-status по sessionId (один на сессию). */
const mergeStatusWatches = new Map<string, Promise<MergeOutcome>>();
/** Токены опроса: cancel инвалидирует текущий цикл. */
const mergePollTokens = new Map<string, number>();
const mergePollTimers = new Map<string, ReturnType<typeof setTimeout>>();
let mergePollsPaused = false;

function setSessionMerging(sessionId: string, merging: boolean) {
  useSessionsStore.setState((state) => {
    if (merging) {
      if (state.mergingWorktreeBySession[sessionId]) return state;
      return {
        mergingWorktreeBySession: {
          ...state.mergingWorktreeBySession,
          [sessionId]: true,
        },
      };
    }
    if (!state.mergingWorktreeBySession[sessionId]) return state;
    const next = { ...state.mergingWorktreeBySession };
    delete next[sessionId];
    return { mergingWorktreeBySession: next };
  });
}

function cancelMergePoll(sessionId: string) {
  const timer = mergePollTimers.get(sessionId);
  if (timer) clearTimeout(timer);
  mergePollTimers.delete(sessionId);
  mergePollTokens.set(sessionId, (mergePollTokens.get(sessionId) ?? 0) + 1);
}

function stopMergeWatch(sessionId: string) {
  cancelMergePoll(sessionId);
  mergeStatusWatches.delete(sessionId);
}

function pauseMergePolls() {
  mergePollsPaused = true;
  const ids = new Set<string>([
    ...mergePollTimers.keys(),
    ...mergePollTokens.keys(),
    ...mergeStatusWatches.keys(),
  ]);
  for (const id of ids) stopMergeWatch(id);
}

function resumeMergeStatusChecks(delayMs = 300) {
  mergePollsPaused = false;
  const state = useSessionsStore.getState();
  for (const [sessionId, merging] of Object.entries(state.mergingWorktreeBySession)) {
    if (!merging) continue;
    void startMergeStatusPolling(sessionId, delayMs);
  }
}

async function applyMergeStatus(
  sessionId: string,
  status: WorktreeMergeStatus,
): Promise<MergeOutcome> {
  const activeMatches = useSessionsStore.getState().activeSessionId === sessionId;
  if (status.hasConflict || status.conflict) {
    setSessionMerging(sessionId, false);
    useSessionsStore.setState((state) => ({
      actionError: withoutActionError(state.actionError, 'merge', sessionId),
      ...(status.conflict && activeMatches
        ? { worktreeConflict: status.conflict, conflictFile: null }
        : {}),
    }));
    if (activeMatches) {
      await useSessionsStore
        .getState()
        .loadWorktreeConflict(sessionId)
        .catch(() => undefined);
    }
    return 'conflict';
  }
  if (status.result?.merged || status.status === 'done') {
    const session = await refreshSessionAfterMerge(sessionId);
    useSessionsStore.setState((state) => ({
      actionError: withoutActionError(state.actionError, 'merge', sessionId),
      ...(state.worktreeConflict?.sessionId === sessionId
        ? { worktreeConflict: null, conflictFile: null, conflictError: null }
        : {}),
      sessions: session
        ? state.sessions
        : state.sessions.map((item) =>
            item.id === sessionId && item.worktree
              ? {
                  ...item,
                  worktree: {
                    ...item.worktree,
                    path: null,
                    mergedAt: new Date().toISOString(),
                    missingAt: null,
                  },
                }
              : item,
          ),
    }));
    setSessionMerging(sessionId, false);
    return 'merged';
  }
  if (status.status === 'pending' || status.active) {
    setSessionMerging(sessionId, true);
    return 'pending';
  }
  if (status.status === 'failed' || status.error) {
    setSessionMerging(sessionId, false);
    const mergeError = status.error;
    if (mergeError?.code === 'CONFLICT') {
      if (activeMatches) {
        await useSessionsStore
          .getState()
          .loadWorktreeConflict(sessionId)
          .catch(() => undefined);
      }
      const conflict = useSessionsStore.getState().worktreeConflict;
      if (conflict && conflict.sessionId === sessionId) return 'conflict';
    }
    useSessionsStore.setState({
      actionError: {
        scope: 'merge',
        sessionId,
        code: mergeError?.code ?? null,
        message: mergeError?.message || 'Не удалось влить ветку worktree (squash)',
        details: mergeError?.details ?? null,
        jobId: mergeError?.jobId ?? status.jobId ?? null,
      },
    });
    return 'failed';
  }
  setSessionMerging(sessionId, false);
  return status.status === 'idle' ? 'idle' : 'failed';
}

async function refreshSessionAfterMerge(sessionId: string): Promise<Session | null> {
  const projectId = useSessionsStore.getState().projectId;
  if (!projectId) return null;
  try {
    const sessions = await api<Session[]>(
      `/sessions?projectId=${encodeURIComponent(projectId)}`,
    );
    const current = useSessionsStore.getState();
    if (current.projectId !== projectId) return null;
    const updated = sessions.find((session) => session.id === sessionId) ?? null;
    if (!updated) return null;
    useSessionsStore.setState((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === sessionId ? { ...session, ...updated } : session,
      ),
    }));
    return updated;
  } catch {
    return null;
  }
}

async function fetchMergeStatus(sessionId: string): Promise<WorktreeMergeStatus | null> {
  try {
    return await api<WorktreeMergeStatus>(`/sessions/${sessionId}/worktree/merge-status`);
  } catch {
    return null;
  }
}

function waitForMergeStatus(
  sessionId: string,
  initialDelayMs: number,
): Promise<MergeOutcome> {
  cancelMergePoll(sessionId);
  const token = (mergePollTokens.get(sessionId) ?? 0) + 1;
  mergePollTokens.set(sessionId, token);
  const isCurrent = () => mergePollTokens.get(sessionId) === token;
  return new Promise((resolve) => {
    const finish = (outcome: MergeOutcome) => {
      const timer = mergePollTimers.get(sessionId);
      if (timer) clearTimeout(timer);
      mergePollTimers.delete(sessionId);
      resolve(outcome);
    };
    const tick = async () => {
      mergePollTimers.delete(sessionId);
      if (!isCurrent() || mergePollsPaused) {
        finish('cancelled');
        return;
      }
      const status = await fetchMergeStatus(sessionId);
      if (!isCurrent() || mergePollsPaused) {
        finish('cancelled');
        return;
      }
      if (!status) {
        const timer = setTimeout(tick, MERGE_POLL_INTERVAL_MS);
        mergePollTimers.set(sessionId, timer);
        return;
      }
      const outcome = await applyMergeStatus(sessionId, status);
      if (!isCurrent() || mergePollsPaused) {
        finish('cancelled');
        return;
      }
      if (outcome === 'pending') {
        const timer = setTimeout(tick, MERGE_POLL_INTERVAL_MS);
        mergePollTimers.set(sessionId, timer);
        return;
      }
      finish(outcome);
    };
    const timer = setTimeout(tick, initialDelayMs);
    mergePollTimers.set(sessionId, timer);
  });
}

function startMergeStatusPolling(
  sessionId: string,
  delayMs = MERGE_POLL_INTERVAL_MS,
): Promise<MergeOutcome> {
  if (mergePollsPaused) return Promise.resolve('cancelled');
  const existing = mergeStatusWatches.get(sessionId);
  if (existing) return existing;
  let watch!: Promise<MergeOutcome>;
  watch = waitForMergeStatus(sessionId, delayMs).finally(() => {
    if (mergeStatusWatches.get(sessionId) === watch) {
      mergeStatusWatches.delete(sessionId);
    }
  });
  mergeStatusWatches.set(sessionId, watch);
  return watch;
}

function makeConflictError(message: string): ApiError {
  return new ApiError(message, 400, { code: 'CONFLICT', message, recoverable: true });
}

/**
 * В desktop-режиме всегда подключаемся к API напрямую по его origin.
 * В web-dev подключаемся к API напрямую, минуя WebSocket-прокси Vite:
 * он периодически рвёт соединение (ECONNRESET/EACCES) при перезапусках API.
 * В web-production WebSocket идёт через тот же origin (static-web проксирует /socket.io).
 */
function resolveSocketUrl(): string | undefined {
  const explicit = (import.meta.env.VITE_SOCKET_URL as string | undefined)?.trim();
  if (explicit) return explicit;
  if (isDesktopRuntime()) return getApiOrigin();
  if (!import.meta.env.DEV) return undefined;
  const apiUrl = (import.meta.env.VITE_API_URL as string | undefined)?.trim();
  if (apiUrl) {
    try {
      return new URL(apiUrl).origin;
    } catch {
      // некорректный URL — используем значение по умолчанию ниже
    }
  }
  return `${window.location.protocol}//${window.location.hostname}:3001`;
}

const ACTIVE_SESSION_KEY_PREFIX = 'dev-brain:active-session:';

function readStoredSessionId(projectId: string): string | null {
  try {
    return localStorage.getItem(`${ACTIVE_SESSION_KEY_PREFIX}${projectId}`);
  } catch {
    return null;
  }
}

function persistActiveSession(projectId: string | null, sessionId: string | null) {
  if (!projectId) return;
  try {
    const key = `${ACTIVE_SESSION_KEY_PREFIX}${projectId}`;
    if (sessionId) localStorage.setItem(key, sessionId);
    else localStorage.removeItem(key);
  } catch {
    // localStorage может быть недоступен
  }
}

/** Объединяет сообщения по id, не теряя пришедшее по сокету при запоздавшем HTTP-ответе. */
function mergeMessages(existing: Message[], incoming: Message[]): Message[] {
  const byId = new Map<string, Message>();
  for (const message of existing) byId.set(message.id, message);
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => {
    const diff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  });
}

function appendTextSegment(
  timeline: MessageTimelineSegment[],
  chunk: string,
): MessageTimelineSegment[] {
  const last = timeline[timeline.length - 1];
  if (last?.type === 'text') {
    return [...timeline.slice(0, -1), { ...last, content: last.content + chunk }];
  }
  return [...timeline, { type: 'text', content: chunk }];
}

function appendReasoningSegment(
  timeline: MessageTimelineSegment[],
  chunk: string,
): MessageTimelineSegment[] {
  const last = timeline[timeline.length - 1];
  if (last?.type === 'reasoning') {
    return [...timeline.slice(0, -1), { ...last, content: last.content + chunk }];
  }
  return [...timeline, { type: 'reasoning', content: chunk }];
}

function ensureActionSegment(
  timeline: MessageTimelineSegment[],
  actionId: string,
): MessageTimelineSegment[] {
  if (timeline.some((segment) => segment.type === 'action' && segment.actionId === actionId)) {
    return timeline;
  }
  return [...timeline, { type: 'action', actionId }];
}

function actionCommentKey(messageId: string, actionId: string): string {
  return `${messageId}:${actionId}`;
}

function omitActionCommentStreaming(
  streaming: Record<string, string>,
  key: string,
): Record<string, string> {
  if (!(key in streaming)) return streaming;
  const next = { ...streaming };
  delete next[key];
  return next;
}

function attachActionComment(
  messages: Message[],
  payload: { messageId: string; actionId: string; comment: MessageActionComment },
): Message[] {
  let changed = false;
  const next = messages.map((message) => {
    if (message.id !== payload.messageId || !message.actions) return message;
    let actionChanged = false;
    const actions = message.actions.map((action) => {
      if (action.id !== payload.actionId) return action;
      actionChanged = true;
      return { ...action, comment: payload.comment };
    });
    if (!actionChanged) return message;
    changed = true;
    return { ...message, actions };
  });
  return changed ? next : messages;
}

const EMPTY_LIVE = {
  streaming: '',
  reasoningStreaming: '',
  liveStatus: null as string | null,
  liveActions: [] as MessageAction[],
  liveTimeline: [] as MessageTimelineSegment[],
  forms: [] as OpencodeForm[],
  formError: null as { formId: string | null; message: string } | null,
  permissions: [] as SessionPermission[],
  liveContextUsage: null as OpencodeContextUsage | null,
  liveRunTiming: null as SessionRunTiming | null,
  stopping: false,
};

function emitWithAck<T>(
  currentSocket: Socket,
  event: string,
  payload: unknown,
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!currentSocket.connected) {
      reject(new Error(CONNECTION_LOST_ERROR));
      return;
    }
    currentSocket
      .timeout(15000)
      .emit(
        event,
        payload,
        (
          timeoutError: Error | null,
          response: { ok?: boolean; error?: string } | undefined,
        ) => {
          if (timeoutError) {
            reject(new Error('Сервер не ответил на запрос'));
            return;
          }
          if (!response || response.ok === false) {
            reject(new Error(response?.error || 'Не удалось выполнить запрос'));
            return;
          }
          resolve(response as T);
        },
      );
  });
}

interface SessionsState {
  projectId: string | null;
  sessions: Session[];
  activeSessionId: string | null;
  messages: Message[];
  loading: boolean;
  messagesLoading: boolean;
  /** Состояние соединения Socket.IO, отделённое от ошибок действий. */
  connectionState: ConnectionState;
  connectionError: string | null;
  /** Адресная ошибка последней операции (мерж, worktree, сессия и т.п.). */
  actionError: ActionError | null;
  harnessPresets: HarnessPreset[];
  defaultPresetId: string | null;
  streaming: string;
  reasoningStreaming: string;
  liveStatus: string | null;
  pending: boolean;
  /** Занятость сессий пользователя (все проекты), синхронизируется по сокету. */
  busySessionIds: Record<string, boolean>;
  liveActions: MessageAction[];
  liveTimeline: MessageTimelineSegment[];
  forms: OpencodeForm[];
  formError: { formId: string | null; message: string } | null;
  permissions: SessionPermission[];
  liveContextUsage: OpencodeContextUsage | null;
  /** Метки времени активного прогона (отправка пользователем и фактический старт harness). */
  liveRunTiming: SessionRunTiming | null;
  stopping: boolean;
  /** Идёт создание/отмена worktree по сессии (индикация на тумблере и блокировка отправки). */
  worktreeBusy: Record<string, boolean>;
  /** Ошибка последней операции с worktree по сессии (показывается в композере). */
  worktreeErrors: Record<string, string | null>;
  /** Идёт вмерживание worktree по конкретной сессии (индикатор и блокировка кнопки). */
  mergingWorktreeBySession: Record<string, boolean>;
  /** Активное разрешение конфликта выбранной сессии. */
  worktreeConflict: WorktreeConflictSummary | null;
  conflictFile: WorktreeConflictFileDetails | null;
  conflictLoading: boolean;
  conflictFileLoading: boolean;
  conflictSaving: boolean;
  conflictCompleting: boolean;
  conflictCanceling: boolean;
  conflictError: { message: string; code: string | null } | null;
  actionCommentStreaming: Record<string, string>;
  /** Производное от connectionState === 'connected' (оставлено для существующих мест). */
  connected: boolean;
  connect: (token: string) => void;
  disconnect: () => void;
  clearActionError: () => void;
  clearActionErrorFor: (scope: ActionErrorScope, sessionId?: string) => void;
  loadHarnessPresets: () => Promise<void>;
  load: (projectId: string) => Promise<void>;
  create: (projectId: string) => Promise<boolean>;
  remove: (id: string) => Promise<void>;
  select: (id: string, options?: { markRead?: boolean }) => Promise<void>;
  /** Помечает сессию прочитанной (оптимистично + `PATCH /sessions/:id`). */
  markSessionRead: (id: string) => Promise<void>;
  /** Помечает сессии непрочитанными/прочитанными вручную (контекстное меню). */
  setSessionsUnread: (ids: string[], unread: boolean) => Promise<void>;
  /** Сообщает серверу, какой чат реально виден на экране; видимый чат читается. */
  setVisibleSession: (sessionId: string | null) => void;
  sendMessage: (content: string, attachments?: SessionAttachmentMeta[]) => Promise<void>;
  stopGeneration: () => Promise<void>;
  requestActionComment: (messageId: string, actionId: string) => Promise<MessageActionComment>;
  replyForm: (formId: string, answer: OpencodeFormAnswer) => Promise<void>;
  cancelForm: (formId: string, message?: string) => Promise<void>;
  replyPermission: (
    requestId: string,
    decision: 'once' | 'reject',
    message?: string,
  ) => Promise<void>;
  enableWorktree: (
    sessionId: string,
    options?: { taskId?: string | null },
  ) => Promise<void>;
  cancelWorktree: (
    sessionId: string,
    options?: { disableAuto?: boolean },
  ) => Promise<void>;
  mergeWorktree: (sessionId: string) => Promise<void>;
  loadWorktreeConflict: (sessionId: string) => Promise<WorktreeConflictSummary | null>;
  loadWorktreeConflictFile: (
    sessionId: string,
    path: string,
  ) => Promise<WorktreeConflictFileDetails | null>;
  saveWorktreeConflictFile: (
    sessionId: string,
    input: {
      path: string;
      content?: string;
      deleted?: boolean;
      resolved?: boolean;
      choice?: WorktreeConflictSide | 'delete';
    },
  ) => Promise<WorktreeConflictFileDetails | null>;
  completeWorktreeConflict: (sessionId: string) => Promise<void>;
  cancelWorktreeConflict: (sessionId: string) => Promise<void>;
  restartWorktreeConflictMerge: (sessionId: string) => Promise<void>;
  acceptAllConflictFiles: (
    sessionId: string,
    side: WorktreeConflictSide,
  ) => Promise<void>;
  clearWorktreeConflict: () => void;
  setHarness: (enabled: boolean) => Promise<void>;
  setHarnessPreset: (presetId: string) => Promise<void>;
  setSafeMode: (enabled: boolean) => Promise<void>;
  setRoMode: (enabled: boolean) => Promise<void>;
  reset: () => void;
}

export const useSessionsStore = create<SessionsState>((set, get) => ({
  projectId: null,
  sessions: [],
  activeSessionId: null,
  messages: [],
  loading: false,
  messagesLoading: false,
  connectionState: 'offline',
  connectionError: null,
  actionError: null,
  harnessPresets: [],
  defaultPresetId: null,
  streaming: '',
  reasoningStreaming: '',
  liveStatus: null,
  pending: false,
  busySessionIds: {},
  liveActions: [],
  liveTimeline: [],
  forms: [],
  formError: null,
  permissions: [],
  liveContextUsage: null,
  liveRunTiming: null,
  stopping: false,
  worktreeBusy: {},
  worktreeErrors: {},
  mergingWorktreeBySession: {},
  worktreeConflict: null,
  conflictFile: null,
  conflictLoading: false,
  conflictFileLoading: false,
  conflictSaving: false,
  conflictCompleting: false,
  conflictCanceling: false,
  conflictError: null,
  actionCommentStreaming: {},
  connected: false,

  connect: (token) => {
    if (socket) socket.disconnect();
    const currentSocket = io(resolveSocketUrl(), {
      auth: { token },
      transports: ['polling', 'websocket'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      reconnectionDelayMax: 5000,
      randomizationFactor: 0.5,
      timeout: 20000,
    });
    socket = currentSocket;

    currentSocket.on('connect', () => {
      if (socket !== currentSocket) return;
      set({
        connected: true,
        connectionState: 'connected',
        connectionError: null,
      });
      // Опрос статуса мержа, прерванный обрывом связи, возобновляем после reconnect.
      resumeMergeStatusChecks();
      // Подписываемся на статусы всех сессий пользователя, чтобы список чатов
      // показывал работающие сессии независимо от выбранного чата.
      currentSocket.emit('sessions:subscribe');
      emitSessionVisibility(currentSocket);
      const sessionId = get().activeSessionId;
      if (!sessionId) return;
      currentSocket.emit('session:join', { sessionId });
      // После переподключения подтягиваем сообщения, которые могли прийти,
      // пока сокет был разорван (например, ответ, завершившийся без нас).
      void api<Message[]>(`/sessions/${sessionId}/messages`)
        .then((messages) => {
          if (get().activeSessionId !== sessionId) return;
          set((state) => ({ messages: mergeMessages(state.messages, messages) }));
        })
        .catch(() => undefined);
    });

    currentSocket.on('disconnect', () => {
      if (socket !== currentSocket) return;
      // Обрыв соединения не трогает actionError, mergingWorktreeBySession и
      // активное разрешение конфликта: операция на сервере продолжается detached worker'ом.
      pauseMergePolls();
      set({
        connected: false,
        connectionState: 'reconnecting',
        connectionError: CONNECTION_LOST_ERROR,
        pending: false,
        ...EMPTY_LIVE,
        busySessionIds: {},
        actionCommentStreaming: {},
      });
    });

    currentSocket.on('connect_error', () => {
      if (socket !== currentSocket) return;
      pauseMergePolls();
      set({
        connected: false,
        connectionState: 'offline',
        connectionError: CONNECTION_FAILED_ERROR,
        pending: false,
        stopping: false,
        busySessionIds: {},
      });
    });

    currentSocket.on('sessions:busy', (payload: { sessionIds?: string[] }) => {
      const ids = Array.isArray(payload?.sessionIds) ? payload.sessionIds : [];
      set({
        busySessionIds: Object.fromEntries(ids.map((id) => [id, true] as const)),
      });
    });

    currentSocket.on('session:busy', (payload: { sessionId: string; busy: boolean }) => {
      if (!payload?.sessionId) return;
      set((state) => {
        const busySessionIds = { ...state.busySessionIds };
        if (payload.busy) busySessionIds[payload.sessionId] = true;
        else delete busySessionIds[payload.sessionId];
        return { busySessionIds };
      });
    });

    // Живое завершение прогона любой сессии текущего проекта (включая фоновые):
    // сервер шлёт событие один раз на прогон в комнату пользователя.
    currentSocket.on(
      'session:run-finished',
      (payload: {
        sessionId?: string;
        projectId?: string;
        title?: string;
        outcome?: string;
        error?: string;
      }) => {
        if (!payload?.sessionId) return;
        const state = get();
        if (!payload.projectId || payload.projectId !== state.projectId) return;
        const session = state.sessions.find((item) => item.id === payload.sessionId);
        pushRunFinishedNotification({
          sessionId: payload.sessionId,
          title: payload.title || session?.title || 'AI-сессия',
          outcome: normalizeRunOutcome(payload.outcome),
          error: payload.error,
        });
      },
    );

    currentSocket.on(
      'session:state',
      (payload: {
        sessionId: string;
        pending: boolean;
        messages?: Message[];
        streaming?: string;
        reasoningStreaming?: string;
        liveStatus?: string | null;
        liveActions?: MessageAction[];
        liveTimeline?: MessageTimelineSegment[];
        liveForms?: OpencodeForm[];
        livePermissions?: SessionPermission[];
        liveContextUsage?: OpencodeContextUsage | null;
        liveRunTiming?: SessionRunTiming | null;
      }) => {
        if (payload.sessionId !== get().activeSessionId) return;
        set((state) => {
          const merged = Array.isArray(payload.messages)
            ? mergeMessages(state.messages, payload.messages)
            : state.messages;
          if (!payload.pending) {
            return {
              messages: merged,
              messagesLoading: false,
              pending: false,
              ...EMPTY_LIVE,
            };
          }
          return {
            messages: merged,
            messagesLoading: false,
            pending: true,
            ...(typeof payload.streaming === 'string' ? { streaming: payload.streaming } : {}),
            ...(typeof payload.reasoningStreaming === 'string'
              ? { reasoningStreaming: payload.reasoningStreaming }
              : {}),
            ...(payload.liveStatus !== undefined ? { liveStatus: payload.liveStatus } : {}),
            ...(Array.isArray(payload.liveActions) ? { liveActions: payload.liveActions } : {}),
            ...(Array.isArray(payload.liveTimeline) ? { liveTimeline: payload.liveTimeline } : {}),
            ...(Array.isArray(payload.liveForms) ? { forms: payload.liveForms } : {}),
            ...(Array.isArray(payload.livePermissions)
              ? { permissions: payload.livePermissions }
              : {}),
            ...(payload.liveContextUsage !== undefined
              ? { liveContextUsage: payload.liveContextUsage }
              : {}),
            ...(payload.liveRunTiming !== undefined
              ? { liveRunTiming: payload.liveRunTiming }
              : {}),
          };
        });
      },
    );

    currentSocket.on(
      'session:run-timing',
      (payload: { sessionId: string; runTiming: SessionRunTiming | null }) => {
        if (payload.sessionId !== get().activeSessionId) return;
        set({ liveRunTiming: payload.runTiming ?? null });
      },
    );

    currentSocket.on(
      'context:usage',
      (payload: { sessionId: string; contextUsage: OpencodeContextUsage }) => {
        if (payload.sessionId !== get().activeSessionId) return;
        set({ liveContextUsage: payload.contextUsage });
      },
    );

    currentSocket.on('live:reset', (payload: { sessionId: string }) => {
      if (payload.sessionId !== get().activeSessionId) return;
      set({
        streaming: '',
        reasoningStreaming: '',
        liveStatus: null,
        liveActions: [],
        liveTimeline: [],
      });
    });

    currentSocket.on('form:created', (payload: { sessionId: string; form: OpencodeForm }) => {
      if (payload.sessionId !== get().activeSessionId) return;
      set((state) => {
        const index = state.forms.findIndex((form) => form.id === payload.form.id);
        const forms =
          index === -1
            ? [...state.forms, payload.form]
            : state.forms.map((form, formIndex) =>
                formIndex === index ? payload.form : form,
              );
        return {
          forms,
          formError:
            state.formError?.formId === payload.form.id ? null : state.formError,
          pending: true,
        };
      });
    });

    currentSocket.on(
      'form:settled',
      (payload: {
        sessionId: string;
        formId: string;
        status: 'answered' | 'cancelled';
      }) => {
        if (payload.sessionId !== get().activeSessionId) return;
        set((state) => ({
          forms: state.forms.filter((form) => form.id !== payload.formId),
          formError:
            state.formError?.formId === payload.formId ? null : state.formError,
        }));
      },
    );

    currentSocket.on(
      'form:error',
      (payload: { sessionId: string; formId: string | null; message: string }) => {
        if (payload.sessionId !== get().activeSessionId) return;
        set({ formError: { formId: payload.formId, message: payload.message } });
      },
    );

    currentSocket.on(
      'permission:request',
      (payload: { sessionId: string; permission: SessionPermission }) => {
        if (payload.sessionId !== get().activeSessionId) return;
        set((state) => {
          if (state.permissions.some((item) => item.request.id === payload.permission.request.id)) {
            return { pending: true };
          }
          return {
            permissions: [...state.permissions, payload.permission],
            pending: true,
          };
        });
      },
    );

    currentSocket.on(
      'permission:settled',
      (payload: { sessionId: string; requestId: string }) => {
        if (payload.sessionId !== get().activeSessionId) return;
        set((state) => ({
          permissions: state.permissions.filter(
            (item) => item.request.id !== payload.requestId,
          ),
        }));
      },
    );

    currentSocket.on(
      'permission:hint:delta',
      (payload: { sessionId: string; requestId: string; delta: string }) => {
        if (payload.sessionId !== get().activeSessionId || !payload.delta) return;
        set((state) => ({
          permissions: state.permissions.map((item) =>
            item.request.id === payload.requestId
              ? {
                  ...item,
                  hint: (item.hint ?? '') + payload.delta,
                  hintLoading: true,
                  hintError: null,
                }
              : item,
          ),
        }));
      },
    );

    currentSocket.on(
      'permission:hint',
      (payload: {
        sessionId: string;
        requestId: string;
        hint: string;
        assessment?: ActionCommentAssessment | null;
      }) => {
        if (payload.sessionId !== get().activeSessionId) return;
        set((state) => ({
          permissions: state.permissions.map((item) =>
            item.request.id === payload.requestId
              ? {
                  ...item,
                  hint: payload.hint,
                  hintAssessment: payload.assessment ?? item.hintAssessment ?? null,
                  hintLoading: false,
                  hintError: null,
                }
              : item,
          ),
        }));
      },
    );

    currentSocket.on(
      'permission:hint:error',
      (payload: { sessionId: string; requestId: string; message: string }) => {
        if (payload.sessionId !== get().activeSessionId) return;
        set((state) => ({
          permissions: state.permissions.map((item) =>
            item.request.id === payload.requestId
              ? { ...item, hintLoading: false, hintError: payload.message }
              : item,
          ),
        }));
      },
    );

    currentSocket.on('message:created', (message: Message) => {
      if (message.sessionId !== get().activeSessionId) return;
      set((state) => ({
        messages: mergeMessages(state.messages, [message]),
      }));
    });

    currentSocket.on('message:delta', (payload: { sessionId: string; delta: string }) => {
      if (payload.sessionId !== get().activeSessionId) return;
      set((state) => ({
        streaming: state.streaming + payload.delta,
        liveTimeline: appendTextSegment(state.liveTimeline, payload.delta),
        pending: true,
      }));
    });

    currentSocket.on('message:reasoning', (payload: { sessionId: string; delta: string }) => {
      if (payload.sessionId !== get().activeSessionId) return;
      set((state) => ({
        reasoningStreaming: state.reasoningStreaming + payload.delta,
        liveTimeline: appendReasoningSegment(state.liveTimeline, payload.delta),
        pending: true,
      }));
    });

    currentSocket.on('message:status', (payload: { sessionId: string; status: string }) => {
      if (payload.sessionId !== get().activeSessionId) return;
      set({ liveStatus: payload.status || null, pending: true });
    });

    currentSocket.on('message:done', (message: Message) => {
      if (message.sessionId !== get().activeSessionId) return;
      set((state) => ({
        messages: mergeMessages(state.messages, [message]),
        actionError: withoutActionError(state.actionError, 'session', message.sessionId),
        ...EMPTY_LIVE,
        pending: false,
        sessions: state.sessions.map((session) =>
          session.id === message.sessionId
            ? { ...session, updatedAt: new Date().toISOString() }
            : session,
        ),
      }));
    });

    currentSocket.on(
      'tool:event',
      (payload: { sessionId: string; type: string; content: string; action?: MessageAction }) => {
        if (payload.sessionId !== get().activeSessionId) return;
        if (payload.action) {
          const action = payload.action;
          set((state) => {
            const index = state.liveActions.findIndex((item) => item.id === action.id);
            const liveActions =
              index === -1
                ? [...state.liveActions, action]
                : state.liveActions.map((item, itemIndex) =>
                    itemIndex === index ? action : item,
                  );
            return {
              liveActions,
              liveTimeline: ensureActionSegment(state.liveTimeline, action.id),
            };
          });
        } else if (payload.type === 'error') {
          set({
            actionError: {
              scope: 'session',
              sessionId: payload.sessionId,
              code: null,
              message: payload.content,
            },
          });
        }
      },
    );

    currentSocket.on(
      'action:comment:delta',
      (payload: {
        sessionId: string;
        messageId: string;
        actionId: string;
        delta: string;
      }) => {
        if (payload.sessionId !== get().activeSessionId) return;
        if (!payload.delta) return;
        const key = actionCommentKey(payload.messageId, payload.actionId);
        set((state) => ({
          actionCommentStreaming: {
            ...state.actionCommentStreaming,
            [key]: (state.actionCommentStreaming[key] ?? '') + payload.delta,
          },
        }));
      },
    );

    currentSocket.on(
      'action:comment:error',
      (payload: { sessionId: string; messageId: string; actionId: string }) => {
        if (payload.sessionId !== get().activeSessionId) return;
        const key = actionCommentKey(payload.messageId, payload.actionId);
        set((state) => ({
          actionCommentStreaming: omitActionCommentStreaming(
            state.actionCommentStreaming,
            key,
          ),
        }));
      },
    );

    currentSocket.on(
      'action:comment',
      (payload: {
        sessionId: string;
        messageId: string;
        actionId: string;
        comment: MessageActionComment;
      }) => {
        if (payload.sessionId !== get().activeSessionId) return;
        const key = actionCommentKey(payload.messageId, payload.actionId);
        set((state) => ({
          messages: attachActionComment(state.messages, payload),
          actionCommentStreaming: omitActionCommentStreaming(
            state.actionCommentStreaming,
            key,
          ),
        }));
      },
    );

    currentSocket.on(
      'session:updated',
      (payload: {
        sessionId: string;
        title?: string;
        origin?: SessionOrigin;
        worktree?: SessionWorktree | null;
        worktreeDisabled?: boolean;
        preparation?: boolean;
        unread?: boolean;
      }) => {
        const previousSession = get().sessions.find(
          (session) => session.id === payload.sessionId,
        );
        set((state) => ({
          sessions: state.sessions.map((session) =>
            session.id === payload.sessionId
              ? {
                  ...session,
                  ...(typeof payload.title === 'string' ? { title: payload.title } : {}),
                  ...(payload.origin !== undefined ? { origin: payload.origin } : {}),
                  ...(payload.worktree !== undefined ? { worktree: payload.worktree } : {}),
                  ...(typeof payload.worktreeDisabled === 'boolean'
                    ? { worktreeDisabled: payload.worktreeDisabled }
                    : {}),
                  ...(typeof payload.preparation === 'boolean'
                    ? { preparation: payload.preparation }
                    : {}),
                  ...(typeof payload.unread === 'boolean' ? { unread: payload.unread } : {}),
                }
              : session,
          ),
          ...(payload.sessionId === state.worktreeConflict?.sessionId &&
          (payload.worktree?.mergedAt || payload.worktree?.missingAt)
            ? { worktreeConflict: null, conflictFile: null }
            : {}),
        }));
        // Изменение worktree (создание/отмена/мерж/потеря ветки) влияет на
        // эффективный признак `worktreeDone` задач — перечитываем список задач.
        if (payload.worktree !== undefined && typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('dev-brain:tasks-changed', {
              detail: { projectId: previousSession?.projectId ?? null },
            }),
          );
        }
      },
    );

    currentSocket.on('tasks:changed', (payload: { projectId?: string }) => {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('dev-brain:tasks-changed', {
            detail: { projectId: payload?.projectId ?? null },
          }),
        );
      }
    });

    currentSocket.on('session:error', (payload: { sessionId?: string; message: string }) => {
      if (payload.sessionId && payload.sessionId !== get().activeSessionId) return;
      set({
        actionError: {
          scope: 'session',
          sessionId: payload.sessionId ?? get().activeSessionId ?? undefined,
          code: null,
          message: payload.message,
        },
        pending: false,
        ...EMPTY_LIVE,
      });
    });
  },

  disconnect: () => {
    const currentSocket = socket;
    socket = null;
    visibleSessionId = null;
    markReadInFlight.clear();
    pauseMergePolls();
    currentSocket?.disconnect();
    set({
      connected: false,
      connectionState: 'offline',
      connectionError: null,
      pending: false,
      ...EMPTY_LIVE,
      busySessionIds: {},
      actionCommentStreaming: {},
    });
  },

  clearActionError: () => {
    set({ actionError: null });
  },

  clearActionErrorFor: (scope, sessionId) => {
    set((state) => ({
      actionError: withoutActionError(state.actionError, scope, sessionId),
    }));
  },

  loadHarnessPresets: async () => {
    try {
      const data = await api<HarnessPresetsResponse>('/harness/presets');
      set({ harnessPresets: data.presets, defaultPresetId: data.defaultPresetId });
    } catch {
      // список пресетов не критичен для отображения сессий
    }
  },

  load: async (projectId) => {
    const previous = get().activeSessionId;
    if (previous) socket?.emit('session:leave', { sessionId: previous });
    clearRunNotifications();
    set({
      projectId,
      sessions: [],
      activeSessionId: null,
      messages: [],
      loading: true,
      messagesLoading: false,
      actionError: null,
      pending: false,
      worktreeBusy: {},
      worktreeErrors: {},
      worktreeConflict: null,
      conflictFile: null,
      conflictError: null,
      conflictLoading: false,
      conflictFileLoading: false,
      conflictSaving: false,
      conflictCompleting: false,
      conflictCanceling: false,
      ...EMPTY_LIVE,
      actionCommentStreaming: {},
    });
    try {
      const sessions = await api<Session[]>(`/sessions?projectId=${encodeURIComponent(projectId)}`);
      if (get().projectId !== projectId) return;
      const storedId = readStoredSessionId(projectId);
      const first = sessions.find((session) => session.id === storedId) ?? sessions[0] ?? null;
      persistActiveSession(projectId, first?.id ?? null);
      set({ sessions, activeSessionId: first?.id ?? null, loading: false });
      // Автовыбор при загрузке проекта не помечает сессию прочитанной:
      // читает её только явное открытие или видимый чат (session:visibility).
      if (first) void get().select(first.id, { markRead: false });
    } catch (error) {
      if (get().projectId !== projectId) return;
      set({
        loading: false,
        actionError: buildActionError(error, 'Не удалось загрузить сессии', 'other'),
      });
    }
  },

  create: async (projectId) => {
    // Пока запрос уже выполняется, повторные клики/нажатия игнорируем.
    if (createSessionRequest?.projectId === projectId) return false;
    set((state) => ({
      actionError: withoutActionError(state.actionError, 'other'),
    }));

    // Повторный «+»/хоткей в уже открытом полностью пустом чате
    // (нет сообщений, пустой/пробельный черновик, сессия не выполняется)
    // не создаёт дубликат — оставляем текущую сессию активной.
    const state = get();
    const activeId = state.activeSessionId;
    if (
      activeId &&
      !state.messagesLoading &&
      state.sessions.some((item) => item.id === activeId) &&
      !state.pending &&
      !state.busySessionIds[activeId] &&
      state.messages.length === 0 &&
      !hasSessionDraft(activeId)
    ) {
      return false;
    }

    const request = { projectId };
    createSessionRequest = request;
    try {
      const session = await api<Session>('/sessions', {
        method: 'POST',
        body: JSON.stringify({ projectId }),
      });
      if (get().projectId !== projectId) return false;
      const previous = get().activeSessionId;
      if (previous && previous !== session.id) {
        socket?.emit('session:leave', { sessionId: previous });
      }
      persistActiveSession(projectId, session.id);
      set((state) => ({
        sessions: [session, ...state.sessions],
        activeSessionId: session.id,
        messages: [],
        messagesLoading: false,
        pending: false,
        worktreeConflict: null,
        conflictFile: null,
        conflictError: null,
        ...EMPTY_LIVE,
        actionCommentStreaming: {},
      }));
      if (socket?.connected) socket.emit('session:join', { sessionId: session.id });
      return true;
    } catch (error) {
      set({
        actionError: buildActionError(error, 'Не удалось создать сессию', 'other'),
      });
      return false;
    } finally {
      if (createSessionRequest === request) createSessionRequest = null;
    }
  },

  remove: async (id) => {
    set((state) => ({
      actionError: withoutActionError(state.actionError, 'other'),
    }));
    try {
      await api(`/sessions/${id}`, { method: 'DELETE' });
      removeSessionDraft(id);
      const wasActive = get().activeSessionId === id;
      if (wasActive) socket?.emit('session:leave', { sessionId: id });
      const rest = get().sessions.filter((s) => s.id !== id);
      const nextActive = wasActive ? rest[0]?.id ?? null : get().activeSessionId;
      if (wasActive) persistActiveSession(get().projectId, nextActive);
      set({
        sessions: rest,
        activeSessionId: nextActive,
        ...(wasActive
          ? {
              messages: [],
              messagesLoading: false,
              pending: false,
              worktreeConflict: null,
              conflictFile: null,
              conflictError: null,
              ...EMPTY_LIVE,
              actionCommentStreaming: {},
            }
          : {}),
      });
      if (wasActive && nextActive) void get().select(nextActive);
    } catch (error) {
      set({
        actionError: buildActionError(error, 'Не удалось удалить сессию', 'other', id),
      });
    }
  },

  select: async (id, options) => {
    const previous = get().activeSessionId;
    if (previous && previous !== id) {
      socket?.emit('session:leave', { sessionId: previous });
      // Ушли с сессии — её фоновый опрос статуса мержа останавливаем;
      // при возврате или reconnect он возобновится по флагу mergingWorktreeBySession.
      stopMergeWatch(previous);
    }
    persistActiveSession(get().projectId, id);
    set({
      activeSessionId: id,
      messages: [],
      messagesLoading: true,
      pending: false,
      worktreeConflict: null,
      conflictFile: null,
      conflictError: null,
      conflictLoading: false,
      conflictFileLoading: false,
      conflictSaving: false,
      conflictCompleting: false,
      conflictCanceling: false,
      ...EMPTY_LIVE,
      actionCommentStreaming: {},
    });
    if (options?.markRead !== false) void get().markSessionRead(id);
    if (socket?.connected) socket.emit('session:join', { sessionId: id });
    if (get().mergingWorktreeBySession[id]) {
      void startMergeStatusPolling(id, 200);
    }
    void get().loadWorktreeConflict(id).catch(() => undefined);
    try {
      const messages = await api<Message[]>(`/sessions/${id}/messages`);
      if (get().activeSessionId !== id) return;
      set((state) => ({
        messages: mergeMessages(state.messages, messages),
        messagesLoading: false,
      }));
    } catch (error) {
      if (get().activeSessionId !== id) return;
      set({
        messagesLoading: false,
        actionError: buildActionError(
          error,
          'Не удалось загрузить сообщения',
          'session',
          id,
        ),
      });
    }
  },

  markSessionRead: async (id) => {
    const session = get().sessions.find((item) => item.id === id);
    if (!session || session.unread !== true) return;
    if (markReadInFlight.has(id)) return;
    markReadInFlight.add(id);
    set((state) => ({
      sessions: state.sessions.map((item) =>
        item.id === id ? { ...item, unread: false } : item,
      ),
    }));
    try {
      const updated = await api<Session>(`/sessions/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ unread: false }),
      });
      set((state) => ({
        sessions: state.sessions.map((item) =>
          item.id === id ? { ...item, ...updated, unread: false } : item,
        ),
      }));
    } catch {
      set((state) => ({
        sessions: state.sessions.map((item) =>
          item.id === id ? { ...item, unread: true } : item,
        ),
      }));
    } finally {
      markReadInFlight.delete(id);
    }
  },

  setSessionsUnread: async (ids, unread) => {
    const targets = ids.filter((id) =>
      get().sessions.some((session) => session.id === id),
    );
    if (targets.length === 0) return;
    const targetSet = new Set(targets);
    set((state) => ({
      actionError: withoutActionError(state.actionError, 'other'),
      sessions: state.sessions.map((session) =>
        targetSet.has(session.id) ? { ...session, unread } : session,
      ),
    }));
    await Promise.all(
      targets.map(async (id) => {
        try {
          const updated = await api<Session>(`/sessions/${id}`, {
            method: 'PATCH',
            body: JSON.stringify({ unread }),
          });
          set((state) => ({
            sessions: state.sessions.map((session) =>
              session.id === id ? { ...session, ...updated, unread } : session,
            ),
          }));
        } catch (error) {
          set((state) => ({
            actionError: buildActionError(
              error,
              'Не удалось изменить признак непрочитанности',
              'other',
            ),
            sessions: state.sessions.map((session) =>
              session.id === id ? { ...session, unread: !unread } : session,
            ),
          }));
        }
      }),
    );
  },

  setVisibleSession: (sessionId) => {
    const next =
      sessionId && get().sessions.some((session) => session.id === sessionId)
        ? sessionId
        : null;
    if (next === visibleSessionId) {
      if (next) void get().markSessionRead(next);
      return;
    }
    visibleSessionId = next;
    emitSessionVisibility(socket);
    if (next) void get().markSessionRead(next);
  },

  sendMessage: async (content, attachments) => {
    const sessionId = get().activeSessionId;
    const trimmed = content.trim();
    const attachmentIds = (attachments ?? [])
      .map((item) => item.id)
      .filter((id): id is string => Boolean(id));
    const currentSocket = socket;
    if (!sessionId || (!trimmed && attachmentIds.length === 0) || get().pending) return;
    if (!currentSocket || !currentSocket.connected) {
      // Ошибка действия отправки, а не состояния соединения: connectionError
      // отражает только Socket.IO, а композер показывает локальный sendError.
      throw new Error('Нет соединения с сервером');
    }
    set((state) => ({
      pending: true,
      ...EMPTY_LIVE,
      liveRunTiming: { sentAt: Date.now(), startedAt: null, finishedAt: null },
      actionError:
        state.actionError &&
        state.actionError.scope === 'session' &&
        state.actionError.sessionId === sessionId
          ? null
          : state.actionError,
    }));
    currentSocket.emit('session:send', {
      sessionId,
      content: trimmed,
      ...(attachmentIds.length > 0 ? { attachments: attachmentIds } : {}),
    });
  },

  stopGeneration: async () => {
    const sessionId = get().activeSessionId;
    const currentSocket = socket;
    if (!sessionId || !get().pending) return;
    if (!currentSocket) {
      const message = 'Нет соединения с сервером';
      set({
        actionError: {
          scope: 'session',
          sessionId,
          code: null,
          message,
        },
      });
      throw new Error(message);
    }
    set({ stopping: true });
    try {
      await emitWithAck(currentSocket, 'session:stop', { sessionId });
    } catch (error) {
      set({
        stopping: false,
        actionError: buildActionError(
          error,
          'Не удалось остановить генерацию',
          'session',
          sessionId,
        ),
      });
      throw error;
    }
  },

  requestActionComment: async (messageId, actionId) => {
    const sessionId = get().activeSessionId;
    if (!sessionId) throw new Error('Сессия не выбрана');
    const key = actionCommentKey(messageId, actionId);
    set((state) => ({
      actionCommentStreaming: omitActionCommentStreaming(
        state.actionCommentStreaming,
        key,
      ),
    }));
    try {
      const response = await api<{
        sessionId: string;
        messageId: string;
        actionId: string;
        comment: MessageActionComment;
      }>(
        `/sessions/${sessionId}/messages/${messageId}/actions/${encodeURIComponent(actionId)}/comment`,
        { method: 'POST' },
      );
      if (get().activeSessionId === sessionId) {
        set((state) => ({
          messages: attachActionComment(state.messages, {
            messageId,
            actionId,
            comment: response.comment,
          }),
          actionCommentStreaming: omitActionCommentStreaming(
            state.actionCommentStreaming,
            key,
          ),
        }));
      }
      return response.comment;
    } catch (error) {
      if (get().activeSessionId === sessionId) {
        set((state) => ({
          actionCommentStreaming: omitActionCommentStreaming(
            state.actionCommentStreaming,
            key,
          ),
        }));
      }
      throw error;
    }
  },

  replyForm: async (formId, answer) => {
    const sessionId = get().activeSessionId;
    const currentSocket = socket;
    if (!sessionId || !currentSocket) throw new Error(CONNECTION_LOST_ERROR);
    set({ formError: null });
    try {
      await emitWithAck(currentSocket, 'session:form-reply', {
        sessionId,
        formId,
        answer,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Не удалось отправить ответ';
      set({ formError: { formId, message } });
      throw error;
    }
  },

  cancelForm: async (formId, message) => {
    const sessionId = get().activeSessionId;
    const currentSocket = socket;
    if (!sessionId || !currentSocket) throw new Error(CONNECTION_LOST_ERROR);
    set({ formError: null });
    try {
      await emitWithAck(currentSocket, 'session:form-cancel', {
        sessionId,
        formId,
        ...(message ? { message } : {}),
      });
    } catch (error) {
      const messageText =
        error instanceof Error ? error.message : 'Не удалось отменить вопрос';
      set({ formError: { formId, message: messageText } });
      throw error;
    }
  },

  replyPermission: async (requestId, decision, message) => {
    const sessionId = get().activeSessionId;
    const currentSocket = socket;
    if (!sessionId || !currentSocket) throw new Error(CONNECTION_LOST_ERROR);
    await emitWithAck(currentSocket, 'session:permission-reply', {
      sessionId,
      requestId,
      decision,
      ...(message ? { message } : {}),
    });
  },

  enableWorktree: async (sessionId, options) => {
    if (get().worktreeBusy[sessionId]) return;
    set((state) => ({
      worktreeBusy: { ...state.worktreeBusy, [sessionId]: true },
      worktreeErrors: { ...state.worktreeErrors, [sessionId]: null },
    }));
    try {
      const response = await api<{ session: Session; worktree: SessionWorktree }>(
        `/sessions/${sessionId}/worktree`,
        {
          method: 'POST',
          ...(options?.taskId
            ? { body: JSON.stringify({ taskId: options.taskId }) }
            : {}),
        },
      );
      set((state) => {
        const worktreeBusy = { ...state.worktreeBusy };
        delete worktreeBusy[sessionId];
        return {
          worktreeBusy,
          worktreeErrors: { ...state.worktreeErrors, [sessionId]: null },
          actionError: withoutActionError(state.actionError, 'worktree', sessionId),
          sessions: state.sessions.map((session) =>
            session.id === sessionId ? { ...session, ...response.session } : session,
          ),
        };
      });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Не удалось включить отдельную ветку (worktree)';
      set((state) => {
        const worktreeBusy = { ...state.worktreeBusy };
        delete worktreeBusy[sessionId];
        return {
          worktreeBusy,
          worktreeErrors: { ...state.worktreeErrors, [sessionId]: message },
          actionError: buildActionError(
            error,
            'Не удалось включить отдельную ветку (worktree)',
            'worktree',
            sessionId,
          ),
        };
      });
      throw error;
    }
  },

  cancelWorktree: async (sessionId, options) => {
    if (get().worktreeBusy[sessionId]) return;
    set((state) => ({
      worktreeBusy: { ...state.worktreeBusy, [sessionId]: true },
      worktreeErrors: { ...state.worktreeErrors, [sessionId]: null },
    }));
    try {
      const response = await api<{ session: Session; worktree: SessionWorktree | null }>(
        `/sessions/${sessionId}/worktree`,
        {
          method: 'DELETE',
          body: JSON.stringify({ disableAuto: options?.disableAuto === true }),
        },
      );
      set((state) => {
        const worktreeBusy = { ...state.worktreeBusy };
        delete worktreeBusy[sessionId];
        return {
          worktreeBusy,
          worktreeErrors: { ...state.worktreeErrors, [sessionId]: null },
          actionError: withoutActionError(state.actionError, 'worktree', sessionId),
          sessions: state.sessions.map((session) =>
            session.id === sessionId ? { ...session, ...response.session } : session,
          ),
        };
      });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Не удалось отменить отдельную ветку (worktree)';
      set((state) => {
        const worktreeBusy = { ...state.worktreeBusy };
        delete worktreeBusy[sessionId];
        return {
          worktreeBusy,
          worktreeErrors: { ...state.worktreeErrors, [sessionId]: message },
          actionError: buildActionError(
            error,
            'Не удалось отменить отдельную ветку (worktree)',
            'worktree',
            sessionId,
          ),
        };
      });
      throw error;
    }
  },

  mergeWorktree: (sessionId) => {
    const existing = mergeRequests.get(sessionId);
    if (existing) return existing;
    if (get().mergingWorktreeBySession[sessionId]) {
      // Мерж уже отслеживается (например, после reconnect) — не запускаем второй POST.
      const watch = mergeStatusWatches.get(sessionId);
      if (watch) return watch.then(() => undefined);
      return startMergeStatusPolling(sessionId, 200).then(() => undefined);
    }

    let request!: Promise<void>;
    request = (async () => {
      setSessionMerging(sessionId, true);
      useSessionsStore.setState((state) => ({
        actionError: withoutActionError(state.actionError, 'merge', sessionId),
        ...(state.worktreeConflict?.sessionId === sessionId ? { conflictError: null } : {}),
      }));
      try {
        const response = await api<{ session: Session; merge: SessionWorktreeMergeResult }>(
          `/sessions/${sessionId}/worktree/merge`,
          { method: 'POST' },
        );
        cancelMergePoll(sessionId);
        useSessionsStore.setState((state) => ({
          actionError: withoutActionError(state.actionError, 'merge', sessionId),
          ...(state.worktreeConflict?.sessionId === sessionId
            ? { worktreeConflict: null, conflictFile: null, conflictError: null }
            : {}),
          sessions: state.sessions.map((session) =>
            session.id === sessionId ? { ...session, ...response.session } : session,
          ),
        }));
        setSessionMerging(sessionId, false);
      } catch (error) {
        const apiError = error instanceof ApiError ? error : null;
        const code = apiError?.code ?? null;
        if (code === 'CONFLICT') {
          cancelMergePoll(sessionId);
          setSessionMerging(sessionId, false);
          useSessionsStore.setState((state) => ({
            worktreeErrors: { ...state.worktreeErrors, [sessionId]: null },
            actionError: withoutActionError(state.actionError, 'merge', sessionId),
          }));
          await get()
            .loadWorktreeConflict(sessionId)
            .catch(() => undefined);
          throw error;
        }
        if (code === 'MERGE_IN_PROGRESS') {
          // 409: job уже выполняется — это не окончательная ошибка, опрашиваем статус.
          setSessionMerging(sessionId, true);
          const outcome = await startMergeStatusPolling(sessionId, 300);
          if (outcome === 'cancelled') return;
          if (outcome === 'conflict') {
            throw makeConflictError(
              'Обнаружен конфликт слияния — откройте экран разрешения конфликтов',
            );
          }
          if (outcome === 'failed') {
            const mergeError = get().actionError;
            throw new Error(
              mergeError && mergeError.scope === 'merge' && mergeError.sessionId === sessionId
                ? mergeError.message
                : apiError?.message || 'Не удалось влить ветку worktree (squash)',
            );
          }
          if (outcome === 'idle') {
            const message =
              'Вмерживание уже выполняется другим процессом. Повторите попытку после его завершения.';
            useSessionsStore.setState({
              actionError: {
                scope: 'merge',
                sessionId,
                code,
                message,
                details: apiError?.details ?? null,
                jobId: apiError?.jobId ?? null,
              },
            });
            setSessionMerging(sessionId, false);
            throw new Error(message);
          }
          return;
        }
        if (code === 'ACTIVE_RUN') {
          const message = 'Сессия ещё выполняется — мерж будет доступен после завершения';
          cancelMergePoll(sessionId);
          setSessionMerging(sessionId, false);
          set({
            actionError: {
              scope: 'merge',
              sessionId,
              code,
              message,
              details: apiError?.details ?? null,
              jobId: apiError?.jobId ?? null,
            },
          });
          throw error;
        }
        // Сетевая ошибка/Failed to fetch/5xx (рестарт API, обрыв): не показываем сразу
        // «не удалось влить», а перепроверяем фактическое состояние через merge-status.
        const networkOrServerError = !apiError || apiError.status >= 500;
        if (networkOrServerError) {
          setSessionMerging(sessionId, true);
          const outcome = await startMergeStatusPolling(sessionId, 800);
          if (outcome === 'cancelled') return;
          if (outcome === 'conflict') {
            throw makeConflictError(
              'Обнаружен конфликт слияния — откройте экран разрешения конфликтов',
            );
          }
          if (outcome === 'failed') {
            const mergeError = get().actionError;
            throw new Error(
              mergeError && mergeError.scope === 'merge' && mergeError.sessionId === sessionId
                ? mergeError.message
                : 'Не удалось влить ветку worktree (squash)',
            );
          }
          if (outcome === 'idle') {
            const message =
              'Вмерживание не завершено: соединение с сервером было потеряно. Повторите попытку.';
            useSessionsStore.setState({
              actionError: {
                scope: 'merge',
                sessionId,
                code: null,
                message,
                details: null,
                jobId: null,
              },
            });
            setSessionMerging(sessionId, false);
            throw new Error(message);
          }
          return;
        }
        cancelMergePoll(sessionId);
        setSessionMerging(sessionId, false);
        set({
          actionError: buildActionError(
            error,
            'Не удалось влить ветку worktree (squash)',
            'merge',
            sessionId,
          ),
        });
        throw error;
      } finally {
        if (mergeRequests.get(sessionId) === request) {
          mergeRequests.delete(sessionId);
        }
      }
    })();
    mergeRequests.set(sessionId, request);
    return request;
  },

  loadWorktreeConflict: async (sessionId) => {
    set({ conflictLoading: true });
    try {
      const conflict = await api<WorktreeConflictSummary | null>(
        `/sessions/${sessionId}/worktree/conflict`,
      );
      if (get().activeSessionId && get().activeSessionId !== sessionId) {
        return conflict;
      }
      const nextConflict =
        conflict && conflict.sessionId === sessionId ? conflict : null;
      const previousConflictId = get().worktreeConflict?.conflictId ?? null;
      set((state) => ({
        conflictLoading: false,
        worktreeConflict: nextConflict,
        conflictFile:
          nextConflict && nextConflict.conflictId === previousConflictId
            ? state.conflictFile
            : null,
        ...(nextConflict ? {} : { conflictSaving: false }),
      }));
      return conflict;
    } catch (error) {
      set({ conflictLoading: false });
      throw error;
    }
  },

  loadWorktreeConflictFile: async (sessionId, path) => {
    set({ conflictFileLoading: true, conflictError: null });
    try {
      const file = await api<WorktreeConflictFileDetails>(
        `/sessions/${sessionId}/worktree/conflict/file?path=${encodeURIComponent(path)}`,
      );
      set({ conflictFileLoading: false, conflictFile: file });
      return file;
    } catch (error) {
      set({
        conflictFileLoading: false,
        conflictError: {
          message:
            error instanceof Error ? error.message : 'Не удалось загрузить файл конфликта',
          code: error instanceof ApiError ? error.code : null,
        },
      });
      throw error;
    }
  },

  saveWorktreeConflictFile: async (sessionId, input) => {
    set({ conflictSaving: true });
    try {
      const saved = await api<WorktreeConflictFileDetails & { conflict?: WorktreeConflictSummary }>(
        `/sessions/${sessionId}/worktree/conflict/file`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      );
      set((state) => {
        const { conflict, ...file } = saved;
        return {
          conflictSaving: false,
          conflictFile:
            state.conflictFile?.path === input.path ? { ...state.conflictFile, ...file } : state.conflictFile,
          ...(conflict ? { worktreeConflict: conflict } : {}),
        };
      });
      if (!(saved as { conflict?: WorktreeConflictSummary }).conflict) {
        await get().loadWorktreeConflict(sessionId).catch(() => undefined);
      }
      return saved;
    } catch (error) {
      set({
        conflictSaving: false,
        conflictError: {
          message:
            error instanceof Error ? error.message : 'Не удалось сохранить файл конфликта',
          code: error instanceof ApiError ? error.code : null,
        },
      });
      throw error;
    }
  },

  completeWorktreeConflict: async (sessionId) => {
    if (get().conflictCompleting) return;
    set({ conflictCompleting: true, conflictError: null });
    try {
      const response = await api<{ session: Session; merge: SessionWorktreeMergeResult }>(
        `/sessions/${sessionId}/worktree/conflict/complete`,
        { method: 'POST' },
      );
      setSessionMerging(sessionId, false);
      cancelMergePoll(sessionId);
      set((state) => ({
        conflictCompleting: false,
        conflictError: null,
        worktreeConflict: null,
        conflictFile: null,
        actionError: withoutActionError(state.actionError, 'merge', sessionId),
        sessions: state.sessions.map((session) =>
          session.id === sessionId ? { ...session, ...response.session } : session,
        ),
      }));
    } catch (error) {
      set({
        conflictCompleting: false,
        conflictError: {
          message:
            error instanceof Error ? error.message : 'Не удалось завершить слияние',
          code: error instanceof ApiError ? error.code : null,
        },
        ...(error instanceof ApiError && error.code === 'CONFLICT_STALE'
          ? {}
          : {}),
      });
      await get().loadWorktreeConflict(sessionId).catch(() => undefined);
      throw error;
    }
  },

  cancelWorktreeConflict: async (sessionId) => {
    if (get().conflictCanceling) return;
    set({ conflictCanceling: true, conflictError: null });
    try {
      await api(`/sessions/${sessionId}/worktree/conflict`, { method: 'DELETE' });
      set({
        conflictCanceling: false,
        worktreeConflict: null,
        conflictFile: null,
        conflictError: null,
      });
    } catch (error) {
      set({
        conflictCanceling: false,
        conflictError: {
          message: error instanceof Error ? error.message : 'Не удалось отменить разрешение',
          code: error instanceof ApiError ? error.code : null,
        },
      });
      throw error;
    }
  },

  restartWorktreeConflictMerge: async (sessionId) => {
    await api(`/sessions/${sessionId}/worktree/conflict`, { method: 'DELETE' }).catch(
      () => undefined,
    );
    set({ worktreeConflict: null, conflictFile: null, conflictError: null });
    await get().mergeWorktree(sessionId).catch(() => undefined);
  },

  acceptAllConflictFiles: async (sessionId, side) => {
    const conflict = get().worktreeConflict;
    if (!conflict) return;
    set({ conflictSaving: true, conflictError: null });
    try {
      const files = conflict.files.filter((file) => !file.autoMerged);
      for (const file of files) {
        const details = await api<WorktreeConflictFileDetails>(
          `/sessions/${sessionId}/worktree/conflict/file?path=${encodeURIComponent(file.path)}`,
        );
        let body: {
          path: string;
          content?: string;
          deleted?: boolean;
          resolved: boolean;
          choice?: WorktreeConflictSide | 'delete';
        };
        if (details.binary) {
          body = { path: details.path, resolved: true, choice: side };
        } else if (
          details.conflictType === 'modify/delete' ||
          details.conflictType === 'delete/modify'
        ) {
          const sideExists = side === 'ours' ? details.oursExists : details.theirsExists;
          if (sideExists) {
            body = {
              path: details.path,
              content: (side === 'ours' ? details.ours : details.theirs) ?? '',
              resolved: true,
            };
          } else {
            body = { path: details.path, deleted: true, resolved: true };
          }
        } else {
          const sideExists = side === 'ours' ? details.oursExists : details.theirsExists;
          if (sideExists) {
            body = {
              path: details.path,
              content: (side === 'ours' ? details.ours : details.theirs) ?? '',
              resolved: true,
            };
          } else {
            body = { path: details.path, deleted: true, resolved: true };
          }
        }
        await api(`/sessions/${sessionId}/worktree/conflict/file`, {
          method: 'PUT',
          body: JSON.stringify(body),
        });
      }
      const updated = await api<WorktreeConflictSummary | null>(
        `/sessions/${sessionId}/worktree/conflict`,
      );
      set((state) => ({
        conflictSaving: false,
        worktreeConflict: updated,
        conflictFile:
          updated && state.conflictFile
            ? {
                ...state.conflictFile,
                ...(updated.files.find((item) => item.path === state.conflictFile?.path) ?? {}),
              }
            : state.conflictFile,
      }));
      if (get().conflictFile?.path) {
        await get().loadWorktreeConflictFile(sessionId, get().conflictFile!.path).catch(() => undefined);
      }
    } catch (error) {
      set({
        conflictSaving: false,
        conflictError: {
          message:
            error instanceof Error ? error.message : 'Не удалось применить сторону для всех конфликтов',
          code: error instanceof ApiError ? error.code : null,
        },
      });
      throw error;
    }
  },

  clearWorktreeConflict: () => {
    set({
      worktreeConflict: null,
      conflictFile: null,
      conflictError: null,
      conflictLoading: false,
      conflictFileLoading: false,
      conflictSaving: false,
      conflictCompleting: false,
      conflictCanceling: false,
    });
  },

  setHarness: async (enabled) => {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    try {
      const updated = await api<Session>(`/sessions/${sessionId}`, {
        method: 'PATCH',
        body: JSON.stringify({ harnessEnabled: enabled }),
      });
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId ? { ...session, ...updated } : session,
        ),
      }));
    } catch (error) {
      set({
        actionError: buildActionError(
          error,
          'Не удалось переключить harness',
          'session',
          sessionId,
        ),
      });
    }
  },

  setHarnessPreset: async (presetId) => {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    try {
      const updated = await api<Session>(`/sessions/${sessionId}`, {
        method: 'PATCH',
        body: JSON.stringify({ harnessPresetId: presetId }),
      });
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId ? { ...session, ...updated } : session,
        ),
      }));
    } catch (error) {
      set({
        actionError: buildActionError(
          error,
          'Не удалось выбрать пресет harness',
          'session',
          sessionId,
        ),
      });
    }
  },

  setSafeMode: async (enabled) => {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    try {
      const updated = await api<Session>(`/sessions/${sessionId}`, {
        method: 'PATCH',
        body: JSON.stringify({ safeMode: enabled }),
      });
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId ? { ...session, ...updated } : session,
        ),
      }));
    } catch (error) {
      set({
        actionError: buildActionError(
          error,
          'Не удалось переключить безопасный режим',
          'session',
          sessionId,
        ),
      });
    }
  },

  setRoMode: async (enabled) => {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    try {
      const updated = await api<Session>(`/sessions/${sessionId}`, {
        method: 'PATCH',
        body: JSON.stringify({ roMode: enabled }),
      });
      set((state) => ({
        sessions: state.sessions.map((session) =>
          session.id === sessionId ? { ...session, ...updated } : session,
        ),
      }));
    } catch (error) {
      set({
        actionError: buildActionError(
          error,
          'Не удалось переключить режим только чтения (RO)',
          'session',
          sessionId,
        ),
      });
    }
  },

  reset: () => {
    const previous = get().activeSessionId;
    if (previous) socket?.emit('session:leave', { sessionId: previous });
    visibleSessionId = null;
    markReadInFlight.clear();
    emitSessionVisibility(socket);
    const pollIds = new Set<string>([
      ...mergePollTimers.keys(),
      ...mergePollTokens.keys(),
      ...mergeStatusWatches.keys(),
      ...mergeRequests.keys(),
    ]);
    for (const id of pollIds) cancelMergePoll(id);
    clearRunNotifications();
    set({
      projectId: null,
      sessions: [],
      activeSessionId: null,
      messages: [],
      loading: false,
      messagesLoading: false,
      actionError: null,
      pending: false,
      worktreeBusy: {},
      worktreeErrors: {},
      mergingWorktreeBySession: {},
      worktreeConflict: null,
      conflictFile: null,
      conflictLoading: false,
      conflictFileLoading: false,
      conflictSaving: false,
      conflictCompleting: false,
      conflictCanceling: false,
      conflictError: null,
      ...EMPTY_LIVE,
      busySessionIds: {},
      actionCommentStreaming: {},
    });
  },
}));
