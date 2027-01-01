import { create } from 'zustand';

export type RunOutcome = 'completed' | 'failed' | 'interrupted';

export interface RunFinishedPayload {
  sessionId: string;
  title?: string;
  outcome: RunOutcome;
  error?: string;
}

export interface RunNotification {
  id: string;
  sessionId: string;
  title: string;
  outcome: RunOutcome;
  message: string;
  createdAt: number;
}

/** Через сколько миллисекунд in-app уведомление о завершении прогона закрывается само. */
export const RUN_NOTIFICATION_AUTO_CLOSE_MS = 8000;
const MAX_VISIBLE_RUN_NOTIFICATIONS = 5;
const MAX_ERROR_LENGTH = 180;

let nextNotificationId = 0;
const autoCloseTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function formatRunOutcomeMessage(outcome: RunOutcome, error?: string): string {
  if (outcome === 'interrupted') return 'Генерация остановлена пользователем';
  if (outcome === 'failed') {
    const text = (error ?? '').trim();
    if (!text) return 'Ошибка: не удалось завершить операцию';
    const short =
      text.length > MAX_ERROR_LENGTH ? `${text.slice(0, MAX_ERROR_LENGTH - 1)}…` : text;
    return `Ошибка: ${short}`;
  }
  return 'Операция завершена';
}

export function normalizeRunOutcome(value: unknown): RunOutcome {
  return value === 'failed' || value === 'interrupted' ? value : 'completed';
}

interface NotificationsState {
  notifications: RunNotification[];
  dismiss: (id: string) => void;
  clear: () => void;
}

export const useNotificationsStore = create<NotificationsState>((set) => ({
  notifications: [],

  dismiss: (id) => {
    const timer = autoCloseTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      autoCloseTimers.delete(id);
    }
    set((state) => ({
      notifications: state.notifications.filter((item) => item.id !== id),
    }));
  },

  clear: () => {
    for (const timer of autoCloseTimers.values()) clearTimeout(timer);
    autoCloseTimers.clear();
    set({ notifications: [] });
  },
}));

export function pushRunFinishedNotification(
  payload: RunFinishedPayload,
): RunNotification | null {
  if (!payload?.sessionId) return null;
  const outcome = normalizeRunOutcome(payload.outcome);
  const title = (payload.title ?? '').trim() || 'AI-сессия';
  const id = `run-${payload.sessionId}-${++nextNotificationId}`;
  const notification: RunNotification = {
    id,
    sessionId: payload.sessionId,
    title,
    outcome,
    message: formatRunOutcomeMessage(outcome, payload.error),
    createdAt: Date.now(),
  };
  useNotificationsStore.setState((state) => ({
    notifications: [...state.notifications, notification].slice(
      -MAX_VISIBLE_RUN_NOTIFICATIONS,
    ),
  }));
  const timer = setTimeout(() => {
    autoCloseTimers.delete(id);
    useNotificationsStore.getState().dismiss(id);
  }, RUN_NOTIFICATION_AUTO_CLOSE_MS);
  autoCloseTimers.set(id, timer);
  return notification;
}

export function clearRunNotifications(): void {
  useNotificationsStore.getState().clear();
}
