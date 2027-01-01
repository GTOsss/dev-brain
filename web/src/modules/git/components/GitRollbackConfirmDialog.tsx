import {
  useEffect,
  useRef,
  type SyntheticEvent as ReactSyntheticEvent,
} from 'react';
import { AlertCircle, Loader2, Undo2 } from 'lucide-react';
import {
  useGitRollbackStore,
  type RollbackRequest,
} from '@/modules/git/rollbackStore';
import type { RollbackSource } from '@/modules/git/rollbackTargets';

const ROLLBACK_PREVIEW_LIMIT = 8;

function restoreFocusAfterClose(source: RollbackSource) {
  const selectors: string[] =
    source === 'commit'
      ? ['[data-commit-rollback-button="true"]', '[data-commit-file-list="true"]']
      : source === 'tasks'
        ? ['[data-tasks-list="true"]']
        : source === 'history'
          ? ['[data-git-history-files="true"]', '[data-git-history-list="true"]']
          : ['[role="tree"][aria-label="Файлы проекта"]', '[data-commit-file-list="true"]'];
  for (const selector of selectors) {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) continue;
    element.focus({ preventScroll: true });
    return;
  }
}

interface RollbackDialogContentProps {
  request: RollbackRequest;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Модальное подтверждение отката (регламент 9-1.4): `Esc`/клик по фону — отмена,
 * `Ctrl/Cmd+Enter` — подтвердить, фокус на «Отмена» и возврат после закрытия,
 * `Tab`/`Shift+Tab` замкнуты в диалоге, во время выполнения кнопки заблокированы.
 */
function RollbackDialogContent({
  request,
  busy,
  error,
  onCancel,
  onConfirm,
}: RollbackDialogContentProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  const onConfirmRef = useRef(onConfirm);
  const busyRef = useRef(busy);
  onCancelRef.current = onCancel;
  onConfirmRef.current = onConfirm;
  busyRef.current = busy;

  const preview = request.paths.slice(0, ROLLBACK_PREVIEW_LIMIT);
  const hiddenCount = request.paths.length - preview.length;

  useEffect(() => {
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!busyRef.current) onCancelRef.current();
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
        if (!event.repeat && !busyRef.current) onConfirmRef.current();
        return;
      }
      if (event.key === 'Tab') {
        const focusables = dialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (!focusables || focusables.length === 0) {
          event.preventDefault();
          dialogRef.current?.focus({ preventScroll: true });
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (event.shiftKey) {
          if (active === first || !dialogRef.current?.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialogRef.current?.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      const restore = restoreFocusRef.current;
      if (restore?.isConnected) {
        restore.focus({ preventScroll: true });
      } else {
        restoreFocusAfterClose(request.source);
      }
    };
    // Фокус ставится и возвращается один раз за жизнь диалога.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dismissOnBackdrop = (event: ReactSyntheticEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && !busyRef.current) {
      onCancelRef.current();
    }
  };

  return (
    <div
      data-git-rollback-backdrop="true"
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/55 p-4"
      onMouseDown={dismissOnBackdrop}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="git-rollback-confirm-title"
        data-git-rollback-confirm="true"
        data-git-rollback-count={request.paths.length}
        tabIndex={-1}
        className="w-full max-w-md rounded-xl border border-slate-700 bg-[#2b2d30] p-4 shadow-2xl outline-none"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
          <AlertCircle size={16} className="shrink-0 text-red-400" />
          <span id="git-rollback-confirm-title">Откатить выбранные изменения?</span>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-slate-400">
          Локальные изменения в выбранных файлах будут потеряны без возможности
          восстановления. Новые (неотслеживаемые) файлы будут удалены с диска.
        </p>
        <ul className="mt-3 max-h-40 overflow-y-auto rounded-md border border-slate-700/70 bg-[#1e1f22] p-1.5 font-mono text-[11px] text-slate-300">
          {preview.map((path) => (
            <li
              key={path}
              data-git-rollback-target={path}
              className="truncate px-1 py-0.5"
              title={path}
            >
              {path}
            </li>
          ))}
          {hiddenCount > 0 && (
            <li className="px-1 py-0.5 text-slate-500">…и ещё {hiddenCount}</li>
          )}
        </ul>

        {error && (
          <div
            data-git-rollback-error="true"
            className="mt-3 rounded-md border border-red-500/40 bg-red-950/40 px-2.5 py-1.5 text-xs text-red-300"
          >
            {error}
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-[11px] text-slate-500">
            Ctrl+Enter — подтвердить · Esc — отмена
          </span>
          <button
            ref={cancelRef}
            type="button"
            data-git-rollback-cancel="true"
            title="Отмена (Esc)"
            disabled={busy}
            onClick={() => onCancelRef.current()}
            className="rounded-md border border-slate-600 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-white/5 hover:text-white disabled:cursor-default disabled:opacity-40"
          >
            Отмена
          </button>
          <button
            type="button"
            data-git-rollback-submit="true"
            title="Откатить (Ctrl+Enter)"
            disabled={busy}
            onClick={() => onConfirmRef.current()}
            className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-red-500 disabled:cursor-default disabled:opacity-50"
          >
            {busy ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <Undo2 size={12} />
            )}
            {busy ? 'Откат…' : `Откатить (${request.paths.length})`}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Глобальная точка отката: общая модалка подтверждения и всплывающее
 * уведомление о результате (для разделов, где нет своего баннера коммита).
 */
export function GitRollbackConfirmDialog() {
  const request = useGitRollbackStore((s) => s.request);
  const busy = useGitRollbackStore((s) => s.busy);
  const error = useGitRollbackStore((s) => s.error);
  const notice = useGitRollbackStore((s) => s.notice);
  const cancelRollback = useGitRollbackStore((s) => s.cancelRollback);
  const confirmRollback = useGitRollbackStore((s) => s.confirmRollback);
  const clearNotice = useGitRollbackStore((s) => s.clearNotice);

  useEffect(() => {
    if (!notice) return;
    const timerId = window.setTimeout(() => clearNotice(), 4000);
    return () => window.clearTimeout(timerId);
  }, [notice, clearNotice]);

  return (
    <>
      {request && (
        <RollbackDialogContent
          request={request}
          busy={busy}
          error={error}
          onCancel={cancelRollback}
          onConfirm={() => void confirmRollback()}
        />
      )}
      {notice && (
        <div
          data-git-rollback-notice={notice.type}
          className={`fixed bottom-6 left-1/2 z-[130] -translate-x-1/2 rounded-md border px-3 py-1.5 text-xs shadow-2xl ${
            notice.type === 'error'
              ? 'border-red-500/50 bg-red-950/90 text-red-200'
              : notice.type === 'warning'
                ? 'border-amber-500/50 bg-amber-950/90 text-amber-200'
                : 'border-emerald-500/50 bg-[#2b2d30] text-slate-200'
          }`}
        >
          {notice.text}
        </div>
      )}
    </>
  );
}
