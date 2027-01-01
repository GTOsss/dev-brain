import { useEffect, useRef } from 'react';
import { AlertTriangle, CheckCircle2, Square, X } from 'lucide-react';
import { openSessionById } from '@/modules/sessions/openSession';
import { useNotificationsStore, type RunNotification, type RunOutcome } from '../store';
import { showSystemRunNotification } from '../systemNotification';

function outcomeIcon(outcome: RunOutcome) {
  if (outcome === 'failed') {
    return <AlertTriangle size={15} className="text-red-400" />;
  }
  if (outcome === 'interrupted') {
    return <Square size={13} className="fill-current text-amber-400" />;
  }
  return <CheckCircle2 size={15} className="text-emerald-400" />;
}

function outcomeTone(outcome: RunOutcome): { border: string; message: string } {
  if (outcome === 'failed') {
    return { border: 'border-red-500/50', message: 'text-red-200/90' };
  }
  if (outcome === 'interrupted') {
    return { border: 'border-amber-500/50', message: 'text-amber-200/90' };
  }
  return { border: 'border-emerald-500/40', message: 'text-slate-300' };
}

/**
 * Глобальный хост всплывающих уведомлений о завершении прогонов AI-сессий.
 * Смонтирован в AppLayout поверх любой панели/раздела. При скрытом или
 * неактивном окне дополнительно показывает системное уведомление (если выдано
 * разрешение Notification API).
 */
export function RunNotificationToastHost() {
  const notifications = useNotificationsStore((state) => state.notifications);
  const dismiss = useNotificationsStore((state) => state.dismiss);
  const seenRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    for (const notification of notifications) {
      if (seenRef.current.has(notification.id)) continue;
      seenRef.current.add(notification.id);
      showSystemRunNotification(notification, () =>
        openSessionById(notification.sessionId),
      );
    }
    if (seenRef.current.size > 200) {
      const alive = new Set(notifications.map((item) => item.id));
      for (const id of seenRef.current) {
        if (!alive.has(id)) seenRef.current.delete(id);
      }
    }
  }, [notifications]);

  if (notifications.length === 0) return null;

  const openNotification = (notification: RunNotification) => {
    dismiss(notification.id);
    openSessionById(notification.sessionId);
  };

  return (
    <div
      data-run-toast-host="true"
      className="pointer-events-none fixed bottom-4 right-4 z-[200] flex w-[min(360px,calc(100vw-2rem))] flex-col gap-2"
    >
      {notifications.map((notification) => {
        const tone = outcomeTone(notification.outcome);
        return (
          <div
            key={notification.id}
            data-run-toast="true"
            data-run-toast-outcome={notification.outcome}
            role="status"
            aria-live="polite"
            className={`pointer-events-auto flex items-start gap-2 rounded-lg border ${tone.border} bg-[#2b2d30] px-3 py-2.5 text-xs shadow-2xl`}
          >
            <span className="mt-0.5 shrink-0">{outcomeIcon(notification.outcome)}</span>
            <button
              type="button"
              data-run-toast-open="true"
              title="Открыть сессию"
              onClick={() => openNotification(notification)}
              className="min-w-0 flex-1 text-left"
            >
              <span
                className="block truncate font-semibold text-slate-100"
                title={notification.title}
              >
                {notification.title}
              </span>
              <span
                className={`mt-0.5 block break-words leading-relaxed ${tone.message}`}
              >
                {notification.message}
              </span>
            </button>
            <button
              type="button"
              title="Закрыть"
              aria-label="Закрыть уведомление"
              data-run-toast-dismiss="true"
              onClick={() => dismiss(notification.id)}
              className="shrink-0 rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
