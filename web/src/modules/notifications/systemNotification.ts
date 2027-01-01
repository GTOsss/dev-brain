import type { RunNotification } from './store';

/** Окно/вкладка скрыта или не в фокусе — системное уведомление уместно. */
export function isWindowHiddenOrUnfocused(): boolean {
  if (typeof document === 'undefined' || typeof window === 'undefined') return false;
  if (document.visibilityState !== 'visible') return true;
  try {
    return !document.hasFocus();
  } catch {
    return false;
  }
}

/** Системное уведомление доступно и окно не на виду; при отказе/недоступности — false. */
export function isSystemNotificationAvailable(): boolean {
  if (typeof Notification === 'undefined') return false;
  if (Notification.permission !== 'granted') return false;
  return isWindowHiddenOrUnfocused();
}

/**
 * Показывает системное уведомление через Notification API (только при выданном
 * разрешении и скрытом/неактивном окне). Любые ошибки API проглатываются:
 * in-app toast показывается в любом случае.
 */
export function showSystemRunNotification(
  notification: RunNotification,
  onActivate: () => void,
): void {
  try {
    if (!isSystemNotificationAvailable()) return;
    const native = new Notification(notification.title, {
      body: notification.message,
      tag: `dev-brain:run:${notification.id}`,
    });
    native.onclick = () => {
      try {
        window.focus();
      } catch {
        // фокус окна может быть недоступен
      }
      try {
        native.close();
      } catch {
        // ignore
      }
      try {
        onActivate();
      } catch {
        // ignore
      }
    };
  } catch {
    // Notification API может быть недоступен или запрещён — остаётся in-app toast.
  }
}
