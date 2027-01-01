import {
  useEffect,
  useRef,
  type RefObject,
  type SyntheticEvent as ReactSyntheticEvent,
} from 'react';
import { AlertTriangle, ArrowLeft, Check, Loader2 } from 'lucide-react';
import type { WorktreeConflictSide } from '@/shared/types';

interface WorktreeConflictConfirmDialogProps {
  /** `cancel-resolution` — отмена разрешения конфликта; `accept-all` — принять сторону для всех файлов. */
  variant: 'cancel-resolution' | 'accept-all';
  /** Сторона для варианта `accept-all`. */
  side?: WorktreeConflictSide;
  /** Число конфликтных файлов для варианта `accept-all`. */
  conflictCount?: number;
  /** Идёт операция: кнопки заблокированы, Esc/клик по фону игнорируются. */
  busy?: boolean;
  /** Куда вернуть фокус после закрытия (например, кнопка-инициатор). */
  returnFocusRef?: RefObject<HTMLElement | null>;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Модальное подтверждение экрана разрешения merge-конфликтов (регламент 9-1.4):
 * ARIA-имя, `Esc` (capture)/клик по фону — отмена, `Ctrl/Cmd+Enter` — подтвердить,
 * фокус внутрь (на безопасную кнопку) и возврат после закрытия, `Tab`-ловушка,
 * блокировка кнопок на время операции, видимые подсказки хоткеев.
 */
export function WorktreeConflictConfirmDialog({
  variant,
  side,
  conflictCount,
  busy = false,
  returnFocusRef,
  onCancel,
  onConfirm,
}: WorktreeConflictConfirmDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  const onConfirmRef = useRef(onConfirm);
  const busyRef = useRef(busy);
  onCancelRef.current = onCancel;
  onConfirmRef.current = onConfirm;
  busyRef.current = busy;

  const isCancelResolution = variant === 'cancel-resolution';
  const sideLabel = side === 'ours' ? 'текущей ветки (слева)' : 'вливаемой ветки (справа)';
  const sideButtonLabel = side === 'ours' ? 'Принять всё слева' : 'Принять всё справа';
  const title = isCancelResolution
    ? 'Отменить разрешение конфликта?'
    : `${sideButtonLabel} (для всех)?`;
  const titleId = isCancelResolution
    ? 'conflict-cancel-confirm-title'
    : 'conflict-accept-all-confirm-title';
  const messageId = isCancelResolution
    ? 'conflict-cancel-confirm-message'
    : 'conflict-accept-all-confirm-message';

  useEffect(() => {
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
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
        const fallbackSelector = isCancelResolution
          ? '[data-conflict-cancel="true"]'
          : '[data-conflict-accept-all-project]';
        document
          .querySelector<HTMLElement>(fallbackSelector)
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
      data-conflict-cancel-confirm-backdrop={isCancelResolution ? 'true' : undefined}
      data-conflict-accept-all-confirm-backdrop={!isCancelResolution ? 'true' : undefined}
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/55 p-4"
      onMouseDown={dismissOnBackdrop}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        data-conflict-cancel-confirm={isCancelResolution ? 'true' : undefined}
        data-conflict-accept-all-confirm={!isCancelResolution ? 'true' : undefined}
        data-conflict-confirm-side={!isCancelResolution ? side : undefined}
        tabIndex={-1}
        className="w-full max-w-md rounded-xl border border-slate-700 bg-[#2b2d30] p-4 shadow-2xl outline-none"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-100">
          <AlertTriangle size={16} className="shrink-0 text-amber-400" />
          <span id={titleId}>{title}</span>
        </div>

        {isCancelResolution ? (
          <p
            id={messageId}
            className="mb-4 text-xs leading-relaxed text-slate-400"
          >
            Черновики и отметки о разрешении будут удалены. Основная папка и ветка worktree не
            изменятся — вмерживание можно будет запустить заново.
          </p>
        ) : (
          <div
            id={messageId}
            className="mb-4 space-y-2 text-xs leading-relaxed text-slate-400"
          >
            <p className="text-slate-300">
              Принять сторону {sideLabel} для всех конфликтных файлов
              {conflictCount && conflictCount > 0 ? ` (${conflictCount})` : ''}?
            </p>
            <p>
              Ручные правки в конфликтах будут заменены, неконфликтные изменения слияния
              сохранятся.
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-[11px] text-slate-500">
            Ctrl+Enter — подтвердить · Esc — отмена
          </span>
          <button
            ref={cancelRef}
            type="button"
            data-conflict-cancel-dismiss={isCancelResolution ? 'true' : undefined}
            data-conflict-accept-all-dismiss={!isCancelResolution ? 'true' : undefined}
            title={isCancelResolution ? 'Продолжить разрешение (Esc)' : 'Отмена (Esc)'}
            disabled={busy}
            onClick={() => onCancelRef.current()}
            className="rounded-md border border-slate-600 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-white/5 hover:text-white disabled:cursor-default disabled:opacity-40"
          >
            {isCancelResolution ? 'Продолжить разрешение' : 'Отмена'}
          </button>
          <button
            type="button"
            data-conflict-cancel-confirm-button={isCancelResolution ? 'true' : undefined}
            data-conflict-accept-all-confirm-button={!isCancelResolution ? 'true' : undefined}
            title={
              isCancelResolution
                ? 'Отменить разрешение (Ctrl+Enter)'
                : `${sideButtonLabel} (Ctrl+Enter)`
            }
            disabled={busy}
            onClick={() => onConfirmRef.current()}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold text-white transition disabled:cursor-default disabled:opacity-50 ${
              isCancelResolution
                ? 'bg-rose-600 hover:bg-rose-500'
                : side === 'ours'
                  ? 'bg-blue-600 hover:bg-blue-500'
                  : 'bg-emerald-600 hover:bg-emerald-500'
            }`}
          >
            {busy ? (
              <Loader2 size={12} className="animate-spin" />
            ) : isCancelResolution ? (
              <ArrowLeft size={12} />
            ) : (
              <Check size={12} />
            )}
            {isCancelResolution
              ? busy
                ? 'Отмена…'
                : 'Отменить разрешение'
              : busy
                ? 'Применение…'
                : sideButtonLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
