import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import { ApiError } from '@/shared/api/client';
import { isTopModalLayer, useModalLayer } from '@/shared/ui/modalLayer';
import { useSessionsStore } from '@/modules/sessions/store';
import {
  cancelOpenCodeAuth,
  completeOpenCodeAuth,
  getOpenCodeAuthAttempt,
  reopenOpenCodeAuthBrowser,
  startOpenCodeAuth,
} from './api';
import { useOpenCodeAuthStore } from './store';
import type {
  OpenCodeAuthAttemptInfo,
  OpenCodeAuthAttemptState,
  OpenCodeAuthStatus,
} from './types';

type DialogView =
  | 'loading'
  | 'idle'
  | 'starting'
  | 'pending'
  | 'completing'
  | 'success'
  | 'error';

type ErrorAction = 'status' | 'start';

function formatExpiry(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
  try {
    return new Date(timestamp).toLocaleTimeString('ru-RU', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function accountTitle(account: OpenCodeAuthStatus['account']): string {
  if (!account) return '';
  return [account.label, account.email].filter(Boolean).join(' · ');
}

export function OpenCodeAuthDialog() {
  const closeDialog = useOpenCodeAuthStore((s) => s.closeDialog);
  const authStatus = useOpenCodeAuthStore((s) => s.status);

  const [view, setViewState] = useState<DialogView>('loading');
  const [attempt, setAttemptState] = useState<OpenCodeAuthAttemptInfo | null>(null);
  const [code, setCode] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorAction, setErrorAction] = useState<ErrorAction>('start');
  const [browserNotice, setBrowserNotice] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const codeInputRef = useRef<HTMLInputElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const mountedRef = useRef(true);
  const viewRef = useRef<DialogView>('loading');
  const attemptRef = useRef<OpenCodeAuthAttemptInfo | null>(null);
  const isBusyRef = useRef(false);
  const closeDialogRef = useRef(closeDialog);
  const primaryActionRef = useRef<(() => void) | null>(null);
  const handleAttemptResultRef = useRef<(result: OpenCodeAuthAttemptState) => void>(() => undefined);
  const modalLayer = useModalLayer(true);

  closeDialogRef.current = closeDialog;

  const updateView = useCallback((next: DialogView) => {
    viewRef.current = next;
    setViewState(next);
  }, []);

  const updateAttempt = useCallback((next: OpenCodeAuthAttemptInfo | null) => {
    attemptRef.current = next;
    setAttemptState(next);
  }, []);

  const applySuccess = useCallback(
    (result: OpenCodeAuthAttemptState) => {
      updateAttempt(null);
      setErrorMessage(null);
      setBrowserNotice(null);
      updateView('success');
      const nextStatus: OpenCodeAuthStatus = {
        authorized: true,
        ...(result.account ? { account: result.account } : {}),
      };
      useOpenCodeAuthStore.getState().setStatus(nextStatus);
      if (!result.account) {
        void useOpenCodeAuthStore.getState().refreshStatus();
      }
      void useSessionsStore.getState().loadHarnessPresets();
    },
    [updateAttempt, updateView],
  );

  const handleAttemptResult = useCallback(
    (result: OpenCodeAuthAttemptState) => {
      if (result.status === 'pending') {
        updateView('pending');
        return;
      }
      if (result.status === 'complete') {
        applySuccess(result);
        return;
      }
      updateAttempt(null);
      setErrorMessage(
        result.message || 'Вход в OpenCode не выполнен. Попробуйте ещё раз.',
      );
      setErrorAction('start');
      updateView('error');
      void useOpenCodeAuthStore.getState().refreshStatus();
    },
    [applySuccess, updateAttempt, updateView],
  );

  handleAttemptResultRef.current = handleAttemptResult;

  const loadStatus = useCallback(async () => {
    updateView('loading');
    setErrorMessage(null);
    await useOpenCodeAuthStore.getState().refreshStatus();
    if (!mountedRef.current) return;
    const state = useOpenCodeAuthStore.getState();
    if (state.error && !state.status) {
      setErrorMessage(state.error);
      setErrorAction('status');
      updateView('error');
      return;
    }
    updateView('idle');
  }, [updateView]);

  const handleStart = useCallback(async () => {
    if (isBusyRef.current) return;
    setErrorMessage(null);
    setBrowserNotice(null);
    setCode('');
    updateView('starting');
    try {
      const info = await startOpenCodeAuth();
      if (!mountedRef.current) {
        void cancelOpenCodeAuth(info.attemptID).catch(() => undefined);
        return;
      }
      updateAttempt(info);
      updateView('pending');
    } catch (error) {
      if (!mountedRef.current) return;
      setErrorMessage(
        error instanceof ApiError
          ? error.message
          : 'Не удалось начать вход в OpenCode. Попробуйте ещё раз.',
      );
      setErrorAction('start');
      updateView('error');
    }
  }, [updateAttempt, updateView]);

  const handleComplete = useCallback(async () => {
    const current = attemptRef.current;
    const value = code.trim();
    if (!current || !value || isBusyRef.current) return;
    setErrorMessage(null);
    setBrowserNotice(null);
    updateView('completing');
    try {
      const result = await completeOpenCodeAuth(current.attemptID, value);
      if (!mountedRef.current) return;
      if (result.status === 'complete') {
        applySuccess(result);
      } else if (result.status === 'pending') {
        updateView('pending');
      } else {
        updateAttempt(null);
        setErrorMessage(
          result.message || 'Вход в OpenCode не выполнен. Попробуйте ещё раз.',
        );
        setErrorAction('start');
        updateView('error');
        void useOpenCodeAuthStore.getState().refreshStatus();
      }
    } catch (error) {
      if (!mountedRef.current) return;
      const message =
        error instanceof ApiError
          ? error.message
          : 'Не удалось подтвердить код. Попробуйте ещё раз.';
      setErrorMessage(message);
      if (error instanceof ApiError && (error.status === 404 || error.status === 410)) {
        updateAttempt(null);
        setErrorAction('start');
        updateView('error');
        void useOpenCodeAuthStore.getState().refreshStatus();
      } else {
        updateView('pending');
      }
    }
  }, [applySuccess, code, updateAttempt, updateView]);

  const handleOpenBrowser = useCallback(async () => {
    const current = attemptRef.current;
    if (!current) return;
    setBrowserNotice(null);
    try {
      const result = await reopenOpenCodeAuthBrowser(current.attemptID);
      if (!mountedRef.current) return;
      const activeAttempt = attemptRef.current;
      if (result.opened && activeAttempt && activeAttempt.attemptID === current.attemptID) {
        updateAttempt({ ...activeAttempt, browserOpened: true });
      }
      if (!result.opened) {
        setBrowserNotice(
          'Не удалось открыть браузер автоматически. Откройте ссылку вручную.',
        );
      }
    } catch (error) {
      if (!mountedRef.current) return;
      setBrowserNotice(
        error instanceof ApiError
          ? error.message
          : 'Не удалось открыть браузер. Откройте ссылку вручную.',
      );
    }
  }, [updateAttempt]);

  // Открытие / закрытие диалога: загрузка статуса, фокус, отмена попытки.
  useEffect(() => {
    mountedRef.current = true;
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelRef.current?.focus({ preventScroll: true });
    void loadStatus();
    return () => {
      mountedRef.current = false;
      const activeAttempt = attemptRef.current;
      attemptRef.current = null;
      if (activeAttempt) {
        void cancelOpenCodeAuth(activeAttempt.attemptID).catch(() => undefined);
      }
      const restore = restoreFocusRef.current;
      const target =
        restore?.isConnected && restore !== document.body
          ? restore
          : document.querySelector<HTMLElement>(
              '[data-help-button="true"], [data-preset-trigger="true"]',
            );
      target?.focus({ preventScroll: true });
    };
  }, [loadStatus]);

  // Опрос статуса попытки входа, пока диалог открыт и ждёт подтверждения.
  useEffect(() => {
    if (view !== 'pending' || !attempt) return;
    const attemptID = attempt.attemptID;
    let cancelled = false;
    let timer: number | null = null;
    const schedule = (delayMs: number) => {
      timer = window.setTimeout(() => {
        void tick();
      }, delayMs);
    };
    const tick = async () => {
      if (cancelled) return;
      try {
        const result = await getOpenCodeAuthAttempt(attemptID);
        if (cancelled) return;
        if (result.status === 'pending') {
          schedule(1500);
          return;
        }
        handleAttemptResultRef.current(result);
      } catch (error) {
        if (cancelled) return;
        const message =
          error instanceof ApiError
            ? error.message
            : 'Не удалось проверить статус входа в OpenCode. Попробуйте ещё раз.';
        if (error instanceof ApiError && error.status === 404) {
          handleAttemptResultRef.current({
            attemptID,
            status: 'expired',
            message,
          });
          return;
        }
        attemptRef.current = null;
        setAttemptState(null);
        setErrorMessage(message);
        setErrorAction('start');
        updateView('error');
        void useOpenCodeAuthStore.getState().refreshStatus();
      }
    };
    schedule(1000);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [view, attempt, updateView]);

  const needsCode = Boolean(attempt && (attempt.mode === 'code' || attempt.paste === true));

  const handlePrimary = useCallback(() => {
    if (isBusyRef.current) return;
    if (viewRef.current === 'idle') {
      if (useOpenCodeAuthStore.getState().status?.authorized) {
        closeDialogRef.current();
      } else {
        void handleStart();
      }
      return;
    }
    if (viewRef.current === 'pending') {
      if (needsCode) void handleComplete();
      return;
    }
    if (viewRef.current === 'success') {
      closeDialogRef.current();
      return;
    }
    if (viewRef.current === 'error') {
      if (errorAction === 'status') void loadStatus();
      else void handleStart();
    }
  }, [errorAction, handleComplete, handleStart, loadStatus, needsCode]);

  isBusyRef.current = view === 'starting' || view === 'completing';
  primaryActionRef.current = handlePrimary;

  // Фокус остаётся внутри диалога при смене состояния.
  useEffect(() => {
    if (view === 'pending' && needsCode) {
      const raf = window.requestAnimationFrame(() => {
        codeInputRef.current?.focus({ preventScroll: true });
      });
      return () => window.cancelAnimationFrame(raf);
    }
    if (!dialogRef.current?.contains(document.activeElement)) {
      cancelRef.current?.focus({ preventScroll: true });
    }
  }, [view, needsCode]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTopModalLayer(modalLayer)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!isBusyRef.current && !event.repeat) closeDialogRef.current();
        return;
      }
      if (
        event.key === 'Enter' &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat && !isBusyRef.current) primaryActionRef.current?.();
        return;
      }
      if (event.key === 'Tab') {
        const root = dialogRef.current;
        if (!root) return;
        const focusables = root.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) {
          event.preventDefault();
          root.focus({ preventScroll: true });
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (event.shiftKey) {
          if (active === first || active === root || !root.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !root.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [modalLayer]);

  const authorized = authStatus?.authorized === true;
  const busy = view === 'starting' || view === 'completing';
  const dismissOnBackdrop = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && !isBusyRef.current) {
      closeDialogRef.current();
    }
  };

  let primaryLabel: string | null = null;
  let primaryDisabled = false;
  if (view === 'idle') {
    primaryLabel = authorized ? 'Готово' : 'Войти в OpenCode';
  } else if (view === 'starting') {
    primaryLabel = 'Запуск входа…';
    primaryDisabled = true;
  } else if (view === 'completing') {
    primaryLabel = 'Завершение входа…';
    primaryDisabled = true;
  } else if (view === 'pending' && needsCode) {
    primaryLabel = 'Подтвердить код';
    primaryDisabled = !code.trim();
  } else if (view === 'success') {
    primaryLabel = 'Готово';
  } else if (view === 'error') {
    primaryLabel = errorAction === 'status' ? 'Проверить снова' : 'Повторить';
  }

  const cancelLabel =
    view === 'pending' || view === 'starting' || view === 'completing'
      ? 'Отмена'
      : 'Закрыть';
  const expiry = attempt ? formatExpiry(attempt.time.expires) : '';

  return (
    <div
      data-opencode-auth-backdrop="true"
      className="fixed inset-0 z-[210] flex items-center justify-center bg-black/55 p-4"
      onMouseDown={dismissOnBackdrop}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="opencode-auth-dialog-title"
        data-opencode-auth-dialog="true"
        data-opencode-auth-state={view}
        tabIndex={-1}
        className="flex w-[min(540px,94vw)] flex-col overflow-hidden rounded-xl border border-slate-700 bg-[#2b2d30] shadow-2xl outline-none"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-black/40 px-4">
          <KeyRound size={16} className="text-blue-400" />
          <span id="opencode-auth-dialog-title" className="text-sm font-semibold text-white">
            Авторизация OpenCode
          </span>
          <button
            type="button"
            data-opencode-auth-close="true"
            title="Закрыть"
            aria-label="Закрыть"
            disabled={busy}
            onClick={() => closeDialogRef.current()}
            className="ml-auto rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white disabled:cursor-default disabled:opacity-40"
          >
            <X size={16} />
          </button>
        </div>

        <div className="space-y-3 p-4 text-xs leading-relaxed text-slate-300">
          {view === 'loading' && (
            <div
              data-opencode-auth-loading="true"
              className="flex items-center gap-2 rounded-md border border-slate-700/70 bg-[#1e1f22] px-3 py-2.5 text-slate-400"
            >
              <Loader2 size={14} className="animate-spin" />
              Проверка авторизации OpenCode…
            </div>
          )}

          {view === 'idle' && authorized && (
            <div
              data-opencode-auth-authorized="true"
              className="space-y-2 rounded-md border border-emerald-500/40 bg-emerald-950/20 px-3 py-2.5"
            >
              <div className="flex items-center gap-2 font-semibold text-emerald-200">
                <CheckCircle2 size={15} className="shrink-0" />
                Вы вошли в OpenCode
              </div>
              {accountTitle(authStatus?.account) && (
                <div className="break-words text-slate-300">
                  Аккаунт: {accountTitle(authStatus?.account)}
                </div>
              )}
              <div className="text-slate-400">
                Облачные модели OpenCode доступны в AI-сессиях и одноразовых вызовах LLM.
              </div>
            </div>
          )}

          {view === 'idle' && !authorized && (
            <div data-opencode-auth-login-intro="true" className="space-y-2">
              <p>
                Войдите в аккаунт OpenCode, чтобы использовать облачные модели
                {' '}
                <span className="font-mono text-slate-200">opencode-go/*</span> и пресет
                «Облачный».
              </p>
              <div className="rounded-md border border-slate-700/70 bg-[#1e1f22] px-3 py-2 text-slate-400">
                Откроется системный браузер для подтверждения входа. После подтверждения
                статус обновится автоматически, перезапуск Dev Brain не требуется.
              </div>
            </div>
          )}

          {view === 'starting' && (
            <div className="flex items-center gap-2 rounded-md border border-slate-700/70 bg-[#1e1f22] px-3 py-2.5 text-slate-400">
              <Loader2 size={14} className="animate-spin" />
              Запуск входа в OpenCode…
            </div>
          )}

          {(view === 'pending' || view === 'completing') && attempt && (
            <div data-opencode-auth-pending="true" className="space-y-2.5">
              {attempt.instructions && (
                <div
                  data-opencode-auth-instructions="true"
                  className="rounded-md border border-blue-500/40 bg-blue-500/[0.08] px-3 py-2 text-sm font-semibold text-blue-100"
                >
                  {attempt.instructions}
                </div>
              )}
              {attempt.notice && (
                <div
                  data-opencode-auth-notice="true"
                  className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-200"
                >
                  {attempt.notice}
                </div>
              )}
              <div className="text-slate-400">
                {attempt.browserOpened
                  ? 'Системный браузер открыт. Подтвердите вход в браузере и вернитесь сюда.'
                  : 'Не удалось автоматически открыть системный браузер. Откройте ссылку вручную.'}
              </div>
              <div className="flex items-start gap-2 rounded-md border border-slate-700/70 bg-[#1e1f22] px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="mb-1 text-slate-500">Ссылка для входа:</div>
                  <a
                    href={attempt.url}
                    target="_blank"
                    rel="noreferrer"
                    data-opencode-auth-url="true"
                    className="break-all font-mono text-[11px] text-blue-300 underline decoration-blue-500/40 underline-offset-2 hover:text-blue-200"
                  >
                    {attempt.url}
                  </a>
                </div>
                <button
                  type="button"
                  data-opencode-auth-open-browser="true"
                  disabled={busy}
                  onClick={() => void handleOpenBrowser()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-600 px-2 py-1 text-[11px] text-slate-200 transition hover:bg-white/5 disabled:cursor-default disabled:opacity-40"
                >
                  <ExternalLink size={12} />
                  Открыть браузер
                </button>
              </div>
              {browserNotice && (
                <div className="text-amber-300" role="status">
                  {browserNotice}
                </div>
              )}
              {needsCode && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="opencode-auth-code"
                    className="block text-slate-300"
                  >
                    {attempt.paste
                      ? 'Вставьте код или ссылку из браузера'
                      : 'Введите код подтверждения из браузера'}
                  </label>
                  <input
                    ref={codeInputRef}
                    id="opencode-auth-code"
                    data-opencode-auth-code="true"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={code}
                    disabled={view === 'completing'}
                    placeholder={
                      attempt.paste ? 'https://… или код' : 'Код подтверждения'
                    }
                    onChange={(event) => setCode(event.target.value)}
                    onKeyDown={(event) => {
                      if (
                        event.key === 'Enter' &&
                        !event.nativeEvent.isComposing &&
                        code.trim() &&
                        view === 'pending'
                      ) {
                        event.preventDefault();
                        void handleComplete();
                      }
                    }}
                    className="w-full rounded-md border border-slate-600 bg-[#1e1f22] px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none transition focus:border-blue-500 disabled:opacity-50"
                  />
                </div>
              )}
              <div
                data-opencode-auth-waiting="true"
                className="flex flex-wrap items-center gap-2 text-slate-400"
              >
                {view === 'completing' ? (
                  <>
                    <Loader2 size={13} className="animate-spin" />
                    Завершение входа…
                  </>
                ) : (
                  <>
                    <Loader2 size={13} className="animate-spin" />
                    Ожидание подтверждения входа в браузере…
                    {expiry && <span className="text-slate-500">до {expiry}</span>}
                  </>
                )}
              </div>
            </div>
          )}

          {view === 'success' && (
            <div
              data-opencode-auth-success="true"
              className="space-y-2 rounded-md border border-emerald-500/40 bg-emerald-950/20 px-3 py-2.5"
            >
              <div className="flex items-center gap-2 font-semibold text-emerald-200">
                <CheckCircle2 size={15} className="shrink-0" />
                Вход в OpenCode выполнен
              </div>
              {accountTitle(authStatus?.account) && (
                <div className="break-words text-slate-300">
                  Аккаунт: {accountTitle(authStatus?.account)}
                </div>
              )}
              <div className="text-slate-400">
                Облачные модели OpenCode подключены и доступны без перезапуска.
              </div>
            </div>
          )}

          {view === 'error' && (
            <div
              data-opencode-auth-error="true"
              role="alert"
              className="flex items-start gap-2 rounded-md border border-red-500/40 bg-red-950/30 px-3 py-2.5 text-red-200"
            >
              <AlertTriangle size={14} className="mt-0.5 shrink-0 text-red-400" />
              <div className="min-w-0 flex-1 break-words">
                {errorMessage || 'Не удалось выполнить вход в OpenCode. Попробуйте ещё раз.'}
              </div>
            </div>
          )}

          {errorMessage && view === 'pending' && (
            <div
              data-opencode-auth-inline-error="true"
              role="alert"
              className="flex items-start gap-2 rounded-md border border-red-500/40 bg-red-950/30 px-3 py-2 text-red-200"
            >
              <AlertTriangle size={13} className="mt-0.5 shrink-0 text-red-400" />
              <div className="min-w-0 flex-1 break-words">{errorMessage}</div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-black/30 px-4 py-3">
          <span className="mr-auto text-[11px] text-slate-500">
            {primaryLabel
              ? `Ctrl+Enter — ${primaryLabel.toLowerCase()} · Esc — закрыть`
              : 'Esc — закрыть'}
          </span>
          <button
            ref={cancelRef}
            type="button"
            data-opencode-auth-cancel="true"
            title={`${cancelLabel} (Esc)`}
            disabled={busy}
            onClick={() => closeDialogRef.current()}
            className="rounded-md border border-slate-600 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-white/5 hover:text-white disabled:cursor-default disabled:opacity-40"
          >
            {cancelLabel}
          </button>
          {primaryLabel && (
            <button
              type="button"
              data-opencode-auth-primary="true"
              title={primaryLabel}
              disabled={primaryDisabled}
              onClick={() => handlePrimary()}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-500 disabled:cursor-default disabled:opacity-50"
            >
              {view === 'starting' || view === 'completing' ? (
                <Loader2 size={12} className="animate-spin" />
              ) : view === 'error' ? (
                <RefreshCw size={12} />
              ) : null}
              {primaryLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Глобальный хост диалога авторизации: монтируется один раз в AppLayout. */
export function OpenCodeAuthDialogHost() {
  const open = useOpenCodeAuthStore((s) => s.dialogOpen);
  if (!open) return null;
  return <OpenCodeAuthDialog />;
}
