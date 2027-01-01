import {
  useEffect,
  useMemo,
  useRef,
  type SyntheticEvent as ReactSyntheticEvent,
} from 'react';
import { AlertTriangle, GitBranch, Loader2, Trash2 } from 'lucide-react';
import type { Session } from '@/shared/types';
import { describeSession } from '../sessionPresentation';

interface SessionDeleteConfirmDialogProps {
  /** Все выбранные к удалению сессии. */
  targets: Session[];
  /** Идёт удаление: кнопки заблокированы, закрытие/повторное подтверждение игнорируются. */
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Модальное подтверждение удаления AI-чата(ов) (регламент модальных окон — 9-1):
 * список удаляемых чатов, предупреждение об удалении worktree/ветки/сессии harness
 * при наличии активной отдельной ветки, `Esc`/клик по фону — отмена,
 * `Ctrl/Cmd+Enter` — подтверждение, фокус внутрь и возврат в список после закрытия.
 */
export function SessionDeleteConfirmDialog({
  targets,
  busy = false,
  onCancel,
  onConfirm,
}: SessionDeleteConfirmDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  const onConfirmRef = useRef(onConfirm);
  const busyRef = useRef(busy);
  onCancelRef.current = onCancel;
  onConfirmRef.current = onConfirm;
  busyRef.current = busy;

  const items = useMemo(
    () =>
      targets.map((session) => ({
        session,
        presentation: describeSession(session),
        title: session.title || 'без названия',
      })),
    [targets],
  );
  const worktreeItems = items.filter((item) => item.presentation.worktreeActive);
  const branches = worktreeItems
    .map((item) => item.presentation.worktree?.branch)
    .filter((branch): branch is string => Boolean(branch));
  const multiple = targets.length > 1;
  const hasWorktree = worktreeItems.length > 0;
  const onlyWorktreeTargets = worktreeItems.length === targets.length;
  const confirmLabel = hasWorktree
    ? multiple
      ? `Удалить чаты и ветки (${targets.length})`
      : 'Удалить чат и ветку'
    : multiple
      ? `Удалить (${targets.length})`
      : 'Удалить';

  useEffect(() => {
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelRef.current?.focus();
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
        restore.focus?.({ preventScroll: true });
      } else {
        document
          .querySelector<HTMLElement>('[data-session-list="true"]')
          ?.focus({ preventScroll: true });
      }
    };
  }, []);

  const dismissOnBackdrop = (event: ReactSyntheticEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && !busyRef.current) onCancelRef.current();
  };

  return (
    <div
      data-session-delete-confirm-backdrop="true"
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/55 p-4"
      onMouseDown={dismissOnBackdrop}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="session-delete-confirm-title"
        data-session-delete-confirm="true"
        tabIndex={-1}
        className="w-[min(480px,94vw)] rounded-xl border border-slate-700 bg-[#2b2d30] p-4 shadow-2xl outline-none"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-100">
          <AlertTriangle size={16} className="shrink-0 text-amber-400" />
          <span id="session-delete-confirm-title">Удалить</span>
        </div>

        {multiple ? (
          <p className="mb-2 text-xs leading-relaxed text-slate-300">
            Будут удалены выбранные чаты ({targets.length}) и их история сообщений
            {hasWorktree ? ', а также отдельные git-worktree, ветки и связанные сессии harness OpenCode' : ''}.
          </p>
        ) : (
          <p className="mb-2 break-words text-xs leading-relaxed text-slate-300">
            Чат «{items[0]?.title}» и его история сообщений будут удалены.
          </p>
        )}

        <div
          data-session-delete-count={targets.length}
          className="mb-3 rounded-md border border-slate-700/70 bg-[#1e1f22] px-2 py-1.5"
        >
          <ul
            data-session-delete-list="true"
            className={`space-y-1 text-xs text-slate-200 ${multiple ? 'max-h-40 overflow-y-auto' : ''}`}
          >
            {items.map((item) => (
              <li
                key={item.session.id}
                data-session-delete-target={item.session.id}
                title={item.title}
                className="break-words rounded px-1 py-0.5"
              >
                {item.title}
              </li>
            ))}
          </ul>
        </div>

        {hasWorktree && (
          <div className="mb-3 rounded-md border border-violet-500/40 bg-violet-950/30 px-3 py-2 text-xs leading-relaxed text-violet-100">
            <div className="mb-1 flex items-center gap-1.5 font-semibold text-violet-200">
              <GitBranch size={12} className="shrink-0" />
              <span>
                {multiple
                  ? `Вместе с чатами будут удалены отдельные git-worktree и ветки (${branches.length})`
                  : 'Вместе с чатом будет удалён его отдельный git-worktree и ветка'}
              </span>
            </div>
            <ul className="mb-1 max-h-24 space-y-0.5 overflow-y-auto font-mono text-[11px] text-violet-100">
              {branches.map((branch, index) => (
                <li
                  key={`${branch}-${index}`}
                  data-session-delete-branch={branch}
                  className="break-all"
                >
                  {branch}
                </li>
              ))}
            </ul>
            <div className="text-violet-200/80">
              Незамёрженные изменения в worktree будут потеряны без вмерживания. Связанные
              сессии harness OpenCode также будут удалены.
            </div>
          </div>
        )}

        {multiple && hasWorktree && !onlyWorktreeTargets && (
          <p className="mb-3 text-xs leading-relaxed text-slate-400">
            Чаты без отдельной ветки среди выбранных тоже будут удалены.
          </p>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-[11px] text-slate-500">
            Ctrl+Enter — подтвердить · Esc — отмена
          </span>
          <button
            ref={cancelRef}
            type="button"
            data-session-delete-cancel="true"
            title="Отмена (Esc)"
            disabled={busy}
            onClick={() => onCancelRef.current()}
            className="rounded-md border border-slate-600 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-white/5 hover:text-white disabled:cursor-default disabled:opacity-40"
          >
            Отмена
          </button>
          <button
            type="button"
            data-session-delete-submit="true"
            title={`${confirmLabel} (Ctrl+Enter)`}
            disabled={busy}
            onClick={() => onConfirmRef.current()}
            className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:cursor-default disabled:opacity-50"
          >
            {busy ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <Trash2 size={12} />
            )}
            {busy ? 'Удаление…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
