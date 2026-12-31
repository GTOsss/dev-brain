import { useSessionsStore } from './store';

export type SessionFocusTarget = 'spec-picker' | 'composer' | 'feed';

const MAX_WAIT_MS = 4000;
const SPEC_PICKER_SELECTOR = '[data-spec-picker="true"]';
const COMPOSER_SELECTOR = '[data-session-composer="true"]';
const CHAT_SCROLL_SELECTOR = '[data-chat-scroll="true"]';

let focusFrame: number | null = null;
let focusSessionId: string | null = null;
let focusStartedAt = 0;
let cancelOnUserInput: (() => void) | null = null;

export function resolveSessionFocusTarget(): {
  element: HTMLElement;
  target: SessionFocusTarget;
} | null {
  // Пустой чат: вместо ленты показан обзорщик спецификации.
  const specPicker = document.querySelector<HTMLElement>(SPEC_PICKER_SELECTOR);
  if (specPicker) return { element: specPicker, target: 'spec-picker' };

  const feed = document.querySelector<HTMLElement>(CHAT_SCROLL_SELECTOR);
  const composer = document.querySelector<HTMLElement>(COMPOSER_SELECTOR);
  const state = useSessionsStore.getState();
  const composerDisabled =
    state.pending ||
    !state.connected ||
    Boolean(state.activeSessionId && state.busySessionIds[state.activeSessionId]);
  const composerAvailable =
    Boolean(composer) &&
    composer?.getAttribute('contenteditable') !== 'false' &&
    !composerDisabled;

  if (composer && composerAvailable) return { element: composer, target: 'composer' };
  // Идущая сессия с заблокированным композером (или открытой формой/подтверждением):
  // фокус уходит в ленту, чтобы не потеряться и позволял прокручивать историю.
  if (feed) return { element: feed, target: 'feed' };
  if (composer) return { element: composer, target: 'composer' };
  return null;
}

export function focusSessionContent(): boolean {
  const resolved = resolveSessionFocusTarget();
  if (!resolved) return false;
  resolved.element.focus({ preventScroll: true });
  return document.activeElement === resolved.element;
}

function detachUserInputCancel() {
  if (!cancelOnUserInput) return;
  window.removeEventListener('pointerdown', cancelOnUserInput, true);
  window.removeEventListener('keydown', cancelOnUserInput, true);
  window.removeEventListener('wheel', cancelOnUserInput, true);
  cancelOnUserInput = null;
}

export function cancelPendingSessionFocus() {
  if (focusFrame !== null) {
    window.cancelAnimationFrame(focusFrame);
    focusFrame = null;
  }
  focusSessionId = null;
  detachUserInputCancel();
}

/**
 * Единая точка перевода фокуса при выборе/смене активной AI-сессии.
 * Ждёт окончания загрузки сообщений и сама выбирает предсказуемую цель:
 * пустой чат — `SpecPicker`; чат с историей — композер, если он доступен,
 * иначе лента сообщений. Любое действие пользователя (клик/клавиша/колесо)
 * до завершения ожидания отменяет фокус, чтобы не перехватить его.
 */
export function requestSessionContentFocus(sessionId?: string | null): void {
  if (typeof window === 'undefined') return;
  cancelPendingSessionFocus();
  const expectedSessionId = sessionId ?? useSessionsStore.getState().activeSessionId;
  if (!expectedSessionId) return;
  focusSessionId = expectedSessionId;
  focusStartedAt = performance.now();

  const tick = () => {
    focusFrame = null;
    const state = useSessionsStore.getState();
    if (state.activeSessionId !== focusSessionId) {
      cancelPendingSessionFocus();
      return;
    }
    if (!state.messagesLoading) {
      const resolved = resolveSessionFocusTarget();
      if (resolved) {
        resolved.element.focus({ preventScroll: true });
        if (document.activeElement === resolved.element) {
          cancelPendingSessionFocus();
          return;
        }
      }
    }
    if (performance.now() - focusStartedAt > MAX_WAIT_MS) {
      cancelPendingSessionFocus();
      return;
    }
    focusFrame = window.requestAnimationFrame(tick);
  };

  cancelOnUserInput = () => cancelPendingSessionFocus();
  window.addEventListener('pointerdown', cancelOnUserInput, true);
  window.addEventListener('keydown', cancelOnUserInput, true);
  window.addEventListener('wheel', cancelOnUserInput, true);
  focusFrame = window.requestAnimationFrame(tick);
}
