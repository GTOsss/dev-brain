import { create } from 'zustand';
import { io, Socket } from 'socket.io-client';
import { api, ApiError } from '@/shared/api/client';
import { getApiOrigin, isDesktopRuntime } from '@/shared/api/config';
import { isRuntimeApplyInProgress, useRuntimeStore } from '@/modules/runtime/store';
import { readSessionDraft, removeSessionDraft } from './drafts';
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
  SessionOrigin,
  SessionPermission,
  SessionWorktree,
  SessionWorktreeMergeResult,
  WorktreeConflictFileDetails,
  WorktreeConflictSide,
  WorktreeConflictSummary,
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

export function isSessionsConnectionError(error: string | null | undefined): boolean {
  return error === CONNECTION_LOST_ERROR || error === CONNECTION_FAILED_ERROR;
}

/**
 * Пока применяется/откатывается релиз (оверлей runtime), обрыв Socket.IO
 * ожидаем: connection-ошибки не записываем и не показываем, action-ошибки
 * не трогаем. Когда разделение ошибок из t-20261230-224246-6 появится,
 * эту временную подавляющую механику можно заменить.
 */
function shouldSuppressConnectionErrors(): boolean {
  return isRuntimeApplyInProgress(useRuntimeStore.getState());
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
  error: string | null;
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
  stopping: boolean;
  /** Идёт создание/отмена worktree по сессии (индикация на тумблере и блокировка отправки). */
  worktreeBusy: Record<string, boolean>;
  /** Ошибка последней операции с worktree по сессии (показывается в композере). */
  worktreeErrors: Record<string, string | null>;
  mergingWorktree: boolean;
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
  connected: boolean;
  connect: (token: string) => void;
  disconnect: () => void;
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
  sendMessage: (content: string) => Promise<void>;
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
  reset: () => void;
}

export const useSessionsStore = create<SessionsState>((set, get) => ({
  projectId: null,
  sessions: [],
  activeSessionId: null,
  messages: [],
  loading: false,
  messagesLoading: false,
  error: null,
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
  stopping: false,
  worktreeBusy: {},
  worktreeErrors: {},
  mergingWorktree: false,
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
      set({ connected: true });
      const { error } = get();
      if (error === CONNECTION_LOST_ERROR || error === CONNECTION_FAILED_ERROR) {
        set({ error: null });
      }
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
      const suppress = shouldSuppressConnectionErrors();
      set({
        connected: false,
        pending: false,
        ...EMPTY_LIVE,
        busySessionIds: {},
        actionCommentStreaming: {},
        ...(suppress ? {} : { error: CONNECTION_LOST_ERROR }),
      });
    });

    currentSocket.on('connect_error', () => {
      if (socket !== currentSocket) return;
      const suppress = shouldSuppressConnectionErrors();
      set({
        connected: false,
        ...(suppress ? {} : { error: CONNECTION_FAILED_ERROR }),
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
          };
        });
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
        error: null,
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
          set({ error: payload.content });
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
        error: payload.message,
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
    currentSocket?.disconnect();
    set({
      connected: false,
      pending: false,
      ...EMPTY_LIVE,
      busySessionIds: {},
      actionCommentStreaming: {},
    });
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
    set({
      projectId,
      sessions: [],
      activeSessionId: null,
      messages: [],
      loading: true,
      messagesLoading: false,
      error: null,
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
        error: error instanceof Error ? error.message : 'Не удалось загрузить сессии',
      });
    }
  },

  create: async (projectId) => {
    // Пока запрос уже выполняется, повторные клики/нажатия игнорируем.
    if (createSessionRequest?.projectId === projectId) return false;
    set({ error: null });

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
      readSessionDraft(activeId).trim() === ''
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
      set({ error: error instanceof Error ? error.message : 'Не удалось создать сессию' });
      return false;
    } finally {
      if (createSessionRequest === request) createSessionRequest = null;
    }
  },

  remove: async (id) => {
    set({ error: null });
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
      set({ error: error instanceof Error ? error.message : 'Не удалось удалить сессию' });
    }
  },

  select: async (id, options) => {
    const previous = get().activeSessionId;
    if (previous && previous !== id) {
      socket?.emit('session:leave', { sessionId: previous });
    }
    persistActiveSession(get().projectId, id);
    set({
      activeSessionId: id,
      messages: [],
      messagesLoading: true,
      error: null,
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
        error: error instanceof Error ? error.message : 'Не удалось загрузить сообщения',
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
      error: null,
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
            error:
              error instanceof Error
                ? error.message
                : 'Не удалось изменить признак непрочитанности',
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

  sendMessage: async (content) => {
    const sessionId = get().activeSessionId;
    const trimmed = content.trim();
    const currentSocket = socket;
    if (!sessionId || !trimmed || get().pending) return;
    if (!currentSocket || !currentSocket.connected) {
      if (!shouldSuppressConnectionErrors()) {
        set({ error: CONNECTION_LOST_ERROR });
      }
      throw new Error('Нет соединения с сервером');
    }
    set({
      pending: true,
      ...EMPTY_LIVE,
      error: null,
    });
    currentSocket.emit('session:send', { sessionId, content: trimmed });
  },

  stopGeneration: async () => {
    const sessionId = get().activeSessionId;
    const currentSocket = socket;
    if (!sessionId || !get().pending) return;
    if (!currentSocket) throw new Error(CONNECTION_LOST_ERROR);
    set({ stopping: true });
    try {
      await emitWithAck(currentSocket, 'session:stop', { sessionId });
    } catch (error) {
      set({
        stopping: false,
        error: error instanceof Error ? error.message : 'Не удалось остановить генерацию',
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
        };
      });
      throw error;
    }
  },

  mergeWorktree: async (sessionId) => {
    if (get().mergingWorktree) return;
    set({ mergingWorktree: true, error: null, conflictError: null });
    try {
      const response = await api<{ session: Session; merge: SessionWorktreeMergeResult }>(
        `/sessions/${sessionId}/worktree/merge`,
        { method: 'POST' },
      );
      set((state) => ({
        mergingWorktree: false,
        error: null,
        worktreeConflict: null,
        conflictFile: null,
        conflictError: null,
        sessions: state.sessions.map((session) =>
          session.id === sessionId ? { ...session, ...response.session } : session,
        ),
      }));
    } catch (error) {
      const apiError = error instanceof ApiError ? error : null;
      if (apiError?.code === 'CONFLICT') {
        set({ mergingWorktree: false, error: null, worktreeErrors: {} });
        await get()
          .loadWorktreeConflict(sessionId)
          .catch(() => undefined);
        throw error;
      }
      set({
        mergingWorktree: false,
        error: error instanceof Error ? error.message : 'Не удалось влить ветку worktree (squash)',
      });
      throw error;
    }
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
      set((state) => ({
        conflictCompleting: false,
        conflictError: null,
        worktreeConflict: null,
        conflictFile: null,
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
      set({ error: error instanceof Error ? error.message : 'Не удалось переключить harness' });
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
      set({ error: error instanceof Error ? error.message : 'Не удалось выбрать пресет harness' });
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
        error: error instanceof Error ? error.message : 'Не удалось переключить безопасный режим',
      });
    }
  },

  reset: () => {
    const previous = get().activeSessionId;
    if (previous) socket?.emit('session:leave', { sessionId: previous });
    visibleSessionId = null;
    markReadInFlight.clear();
    emitSessionVisibility(socket);
    set({
      projectId: null,
      sessions: [],
      activeSessionId: null,
      messages: [],
      loading: false,
      messagesLoading: false,
      error: null,
      pending: false,
      worktreeBusy: {},
      worktreeErrors: {},
      mergingWorktree: false,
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

// При входе в ожидание apply/отката убираем уже показанную connection-ошибку;
// ошибки действий при этом не трогаем.
useRuntimeStore.subscribe((state, previous) => {
  if (isRuntimeApplyInProgress(state) && !isRuntimeApplyInProgress(previous)) {
    if (isSessionsConnectionError(useSessionsStore.getState().error)) {
      useSessionsStore.setState({ error: null });
    }
  }
});
