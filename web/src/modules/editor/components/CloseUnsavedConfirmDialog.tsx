import {
  useEffect,
  useRef,
  useState,
  type SyntheticEvent as ReactSyntheticEvent,
} from 'react';
import { AlertTriangle } from 'lucide-react';
import { useCloseUnsavedConfirmStore } from '../documents/closeUnsavedConfirmStore';

interface CloseUnsavedConfirmDialogContentProps {
  fileName: string;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Содержимое модального подтверждения закрытия изменённого файла без сохранения
 * (регламент модальных окон — 9-1.4): `Esc`/клик по фону — отмена, `Ctrl/Cmd+Enter` —
 * подтверждение, фокус внутрь (на «Отмена») и возврат после закрытия.
 */
function CloseUnsavedConfirmDialogContent({
  fileName,
  onCancel,
  onConfirm,
}: CloseUnsavedConfirmDialogContentProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  const onConfirmRef = useRef(onConfirm);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(busy);
  onCancelRef.current = onCancel;
  onConfirmRef.current = onConfirm;
  busyRef.current = busy;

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
        if (!event.repeat && !busyRef.current) {
          setBusy(true);
          onConfirmRef.current();
        }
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
        const fallback =
          document.querySelector<HTMLElement>('.monaco-editor textarea') ??
          document.querySelector<HTMLElement>('[data-editor-tabs="true"]');
        fallback?.focus({ preventScroll: true });
      }
    };
    // Фокус ставится и возвращается один раз за жизнь диалога.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dismissOnBackdrop = (event: ReactSyntheticEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && !busyRef.current) onCancelRef.current();
  };

  const handleConfirm = () => {
    if (busyRef.current) return;
    setBusy(true);
    onConfirmRef.current();
  };

  return (
    <div
      data-close-unsaved-confirm-backdrop="true"
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/55 p-4"
      onMouseDown={dismissOnBackdrop}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="close-unsaved-confirm-title"
        aria-describedby="close-unsaved-confirm-message"
        data-close-unsaved-confirm="true"
        tabIndex={-1}
        className="w-[min(460px,94vw)] rounded-xl border border-slate-700 bg-[#2b2d30] p-4 shadow-2xl outline-none"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-100">
          <AlertTriangle size={16} className="shrink-0 text-amber-400" />
          <span id="close-unsaved-confirm-title">Закрыть файл без сохранения?</span>
        </div>

        <p
          id="close-unsaved-confirm-message"
          className="mb-3 break-words text-xs leading-relaxed text-slate-300"
        >
          Файл «{fileName}» изменён. Несохранённые изменения будут потеряны.
        </p>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-[11px] text-slate-500">
            Ctrl+Enter — подтвердить · Esc — отмена
          </span>
          <button
            ref={cancelRef}
            type="button"
            data-close-unsaved-cancel="true"
            title="Отмена (Esc)"
            disabled={busy}
            onClick={() => onCancelRef.current()}
            className="rounded-md border border-slate-600 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-white/5 hover:text-white disabled:cursor-default disabled:opacity-40"
          >
            Отмена
          </button>
          <button
            type="button"
            data-close-unsaved-submit="true"
            title="Закрыть без сохранения (Ctrl+Enter)"
            disabled={busy}
            onClick={handleConfirm}
            className="rounded-md bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:cursor-default disabled:opacity-50"
          >
            Закрыть без сохранения
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Модальное подтверждение закрытия изменённого файла без сохранения.
 * Открывается через `requestCloseUnsavedConfirm` из `documentService.closeTab`.
 */
export function CloseUnsavedConfirmDialog() {
  const request = useCloseUnsavedConfirmStore((s) => s.request);
  const confirm = useCloseUnsavedConfirmStore((s) => s.confirm);
  const cancel = useCloseUnsavedConfirmStore((s) => s.cancel);
  if (!request) return null;
  return (
    <CloseUnsavedConfirmDialogContent
      key={request.id}
      fileName={request.fileName}
      onCancel={cancel}
      onConfirm={confirm}
    />
  );
}
