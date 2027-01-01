import {
  useEffect,
  useRef,
  type RefObject,
  type SyntheticEvent as ReactSyntheticEvent,
} from 'react';
import { AlertTriangle, Loader2, Trash2 } from 'lucide-react';
import type { ProjectTask } from '@/shared/types';

interface TaskDeleteConfirmDialogProps {
  /** Удаляемая задача. */
  task: ProjectTask;
  /** Идёт удаление: кнопки заблокированы, закрытие/повторное подтверждение игнорируются. */
  busy?: boolean;
  /** Куда вернуть фокус после закрытия (например, кнопка удаления в карточке). */
  returnFocusRef?: RefObject<HTMLElement | null>;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Модальное подтверждение удаления задачи (регламент модальных окон — 9-1.4):
 * заголовок с названием задачи и её id, `Esc`/клик по фону — отмена,
 * `Ctrl/Cmd+Enter` — подтверждение, фокус внутрь (на «Отмена») и возврат после закрытия
 * (в список задач / на кнопку в карточке).
 */
export function TaskDeleteConfirmDialog({
  task,
  busy = false,
  returnFocusRef,
  onCancel,
  onConfirm,
}: TaskDeleteConfirmDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  const onConfirmRef = useRef(onConfirm);
  const busyRef = useRef(busy);
  onCancelRef.current = onCancel;
  onConfirmRef.current = onConfirm;
  busyRef.current = busy;

  const title = task.title || 'без названия';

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
      const preferred = returnFocusRef?.current;
      const restore =
        preferred instanceof HTMLElement && preferred.isConnected
          ? preferred
          : restoreFocusRef.current;
      if (restore?.isConnected) {
        restore.focus?.({ preventScroll: true });
      } else {
        document
          .querySelector<HTMLElement>('[data-tasks-list="true"]')
          ?.focus({ preventScroll: true });
      }
    };
    // Фокус ставится и возвращается один раз за жизнь диалога.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dismissOnBackdrop = (event: ReactSyntheticEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && !busyRef.current) onCancelRef.current();
  };

  return (
    <div
      data-task-delete-confirm-backdrop="true"
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/55 p-4"
      onMouseDown={dismissOnBackdrop}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="task-delete-confirm-title"
        data-task-delete-confirm={task.id}
        tabIndex={-1}
        className="w-[min(460px,94vw)] rounded-xl border border-slate-700 bg-[#2b2d30] p-4 shadow-2xl outline-none"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-100">
          <AlertTriangle size={16} className="shrink-0 text-amber-400" />
          <span id="task-delete-confirm-title">Удалить задачу</span>
        </div>

        <p className="mb-2 break-words text-xs leading-relaxed text-slate-300">
          Задача «{title}» будет удалена без возможности восстановления.
        </p>

        <div className="mb-3 rounded-md border border-slate-700/70 bg-[#1e1f22] px-2 py-1.5">
          <div
            data-task-delete-title="true"
            title={title}
            className="break-words text-xs text-slate-200"
          >
            {title}
          </div>
          <div
            data-task-delete-id="true"
            className="mt-0.5 font-mono text-[11px] text-slate-400"
          >
            {task.id}
          </div>
          {task.source === 'local' && task.path && (
            <div className="mt-0.5 break-all font-mono text-[11px] text-slate-500">
              {task.path}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-[11px] text-slate-500">
            Ctrl+Enter — подтвердить · Esc — отмена
          </span>
          <button
            ref={cancelRef}
            type="button"
            data-task-delete-cancel="true"
            title="Отмена (Esc)"
            disabled={busy}
            onClick={() => onCancelRef.current()}
            className="rounded-md border border-slate-600 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-white/5 hover:text-white disabled:cursor-default disabled:opacity-40"
          >
            Отмена
          </button>
          <button
            type="button"
            data-task-delete-submit="true"
            title="Удалить задачу (Ctrl+Enter)"
            disabled={busy}
            onClick={() => onConfirmRef.current()}
            className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:cursor-default disabled:opacity-50"
          >
            {busy ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <Trash2 size={12} />
            )}
            {busy ? 'Удаление…' : 'Удалить'}
          </button>
        </div>
      </div>
    </div>
  );
}
