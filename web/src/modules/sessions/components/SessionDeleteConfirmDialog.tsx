import {
  useEffect,
  useMemo,
  useRef,
  type SyntheticEvent as ReactSyntheticEvent,
} from 'react';
import { AlertTriangle, GitBranch, Trash2 } from 'lucide-react';
import type { Session } from '@/shared/types';
import { describeSession } from '../sessionPresentation';

interface SessionDeleteConfirmDialogProps {
  /** Все выбранные к удалению сессии (включая сессии без отдельной ветки). */
  targets: Session[];
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Подтверждение удаления чата(ов) с активной отдельной веткой (worktree).
 * Явно предупреждает, что вместе с чатом будут удалены worktree и ветка,
 * незамёрженные изменения потеряются, а связанная сессия harness OpenCode
 * тоже будет удалена.
 */
export function SessionDeleteConfirmDialog({
  targets,
  onCancel,
  onConfirm,
}: SessionDeleteConfirmDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  const items = useMemo(
    () =>
      targets.map((session) => ({
        session,
        presentation: describeSession(session),
      })),
    [targets],
  );
  const worktreeItems = items.filter((item) => item.presentation.worktreeActive);
  const branches = worktreeItems
    .map((item) => item.presentation.worktree?.branch)
    .filter((branch): branch is string => Boolean(branch));
  const multiple = targets.length > 1;
  const onlyWorktreeTargets = worktreeItems.length === targets.length;

  useEffect(() => {
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCancelRef.current();
        return;
      }
      if (event.key === 'Tab') {
        const focusables = dialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (!focusables || focusables.length === 0) return;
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
      if (restore?.isConnected) restore.focus?.({ preventScroll: true });
    };
  }, []);

  const dismissOnBackdrop = (event: ReactSyntheticEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) onCancelRef.current();
  };

  return (
    <div
      data-session-delete-confirm-backdrop="true"
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/55 p-4"
      onMouseDown={dismissOnBackdrop}
      onClick={dismissOnBackdrop}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="session-delete-confirm-title"
        data-session-delete-confirm="true"
        className="w-[min(480px,94vw)] rounded-xl border border-slate-700 bg-[#2b2d30] p-4 shadow-2xl"
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-100">
          <AlertTriangle size={16} className="shrink-0 text-amber-400" />
          <span id="session-delete-confirm-title">
            {multiple
              ? 'Удалить выбранные чаты с отдельными ветками?'
              : 'Удалить чат с отдельной веткой?'}
          </span>
        </div>

        {multiple ? (
          <>
            <p className="mb-2 text-xs leading-relaxed text-slate-300">
              Будут удалены все выбранные чаты ({targets.length}) вместе с их отдельными
              git-worktree, ветками и связанными сессиями harness OpenCode. Незамёрженные
              изменения в worktree будут потеряны без вмерживания.
            </p>
            <div className="mb-3 rounded-md border border-violet-500/40 bg-violet-950/30 px-3 py-2 text-xs">
              <div className="mb-1 flex items-center gap-1.5 font-semibold text-violet-200">
                <GitBranch size={12} className="shrink-0" />
                <span>
                  Ветки, которые будут удалены ({branches.length}):
                </span>
              </div>
              <ul className="space-y-1 font-mono text-[11px] text-violet-100">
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
            </div>
            {!onlyWorktreeTargets && (
              <p className="mb-3 text-xs leading-relaxed text-slate-400">
                Чаты без отдельной ветки среди выбранных тоже будут удалены.
              </p>
            )}
          </>
        ) : (
          <>
            <p className="mb-2 text-xs leading-relaxed text-slate-300">
              Вместе с чатом «{targets[0]?.title || 'без названия'}» будет удалён его отдельный
              git-worktree и ветка{' '}
              <span
                className="break-all font-mono text-violet-200"
                data-session-delete-branch={branches[0] ?? ''}
              >
                {branches[0] ?? 'worktree'}
              </span>
              . Незамёрженные изменения в worktree будут потеряны без вмерживания. Также будет
              удалена связанная сессия harness OpenCode.
            </p>
          </>
        )}

        <div className="flex justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            data-session-delete-cancel="true"
            onClick={() => onCancelRef.current()}
            className="rounded-md border border-slate-600 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-white/5 hover:text-white"
          >
            Отмена
          </button>
          <button
            type="button"
            data-session-delete-submit="true"
            onClick={() => onConfirm()}
            className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-500"
          >
            <Trash2 size={12} />
            Удалить чат и ветку
          </button>
        </div>
      </div>
    </div>
  );
}
