import {
  useEffect,
  useRef,
  type SyntheticEvent as ReactSyntheticEvent,
} from 'react';
import { RefreshCw } from 'lucide-react';
import { isTopModalLayer, useModalLayer } from '@/shared/ui/modalLayer';
import { formatBuiltAt, shortCommit } from '../format';
import type { RuntimeRelease } from '../types';
import { getRuntimeOverlayPhase, useRuntimeStore } from '../store';

interface RuntimeConfirmDialogContentProps {
  release: RuntimeRelease;
  /** Идёт применение: кнопки заблокированы, закрытие/повторное подтверждение игнорируются. */
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Содержимое подтверждения обновления (регламент модальных окон — 9-1.4):
 * `Esc`/клик по фону — отмена, `Ctrl/Cmd+Enter` — подтверждение, фокус внутрь
 * (на «Отмена») и возврат на кнопку «Обновить версию» в About после закрытия.
 */
function RuntimeConfirmDialogContent({
  release,
  busy = false,
  onCancel,
  onConfirm,
}: RuntimeConfirmDialogContentProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  const onConfirmRef = useRef(onConfirm);
  const busyRef = useRef(busy);
  const modalLayer = useModalLayer(true);
  onCancelRef.current = onCancel;
  onConfirmRef.current = onConfirm;
  busyRef.current = busy;

  useEffect(() => {
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTopModalLayer(modalLayer)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat && !busyRef.current) onCancelRef.current();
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
      const preferred = restoreFocusRef.current;
      const restore =
        preferred?.isConnected && preferred !== document.body
          ? preferred
          : document.querySelector<HTMLElement>('[data-about-apply="true"]');
      restore?.focus({ preventScroll: true });
    };
    // Фокус ставится и возвращается один раз за жизнь диалога.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dismissOnBackdrop = (event: ReactSyntheticEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && !busyRef.current) onCancelRef.current();
  };

  return (
    <div
      data-runtime-confirm-backdrop="true"
      className="fixed inset-0 z-[190] flex items-center justify-center bg-black/45 p-4"
      onMouseDown={dismissOnBackdrop}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="runtime-confirm-title"
        data-runtime-confirm="dialog"
        tabIndex={-1}
        className="w-[min(440px,92vw)] rounded-xl border border-slate-700 bg-[#2b2d30] p-4 shadow-2xl outline-none"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-100">
          <RefreshCw size={16} className="text-blue-400" />
          <span id="runtime-confirm-title">Обновить версию?</span>
        </div>

        <div className="mb-3 space-y-1.5 rounded-md border border-slate-700/70 bg-[#1e1f22] px-3 py-2 text-xs">
          <div className="flex gap-2">
            <span className="w-20 shrink-0 text-slate-500">Релиз</span>
            <span className="min-w-0 break-all font-mono text-slate-200">
              {release.id}
            </span>
          </div>
          <div className="flex gap-2">
            <span className="w-20 shrink-0 text-slate-500">Коммит</span>
            <span
              className="min-w-0 break-all font-mono text-slate-200"
              title={release.commit || undefined}
            >
              {shortCommit(release.commit)}
            </span>
          </div>
          <div className="flex gap-2">
            <span className="w-20 shrink-0 text-slate-500">Сборка</span>
            <span className="min-w-0 text-slate-200">
              {formatBuiltAt(release.builtAt)}
            </span>
          </div>
        </div>

        <p className="mb-4 text-xs leading-relaxed text-slate-400">
          Backend будет перезапущен на новую версию, а страница автоматически
          перезагрузится после успешного применения. Текущие запросы могут прерваться.
        </p>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-[11px] text-slate-500">
            Ctrl+Enter — подтвердить · Esc — отмена
          </span>
          <button
            ref={cancelRef}
            type="button"
            data-runtime-confirm="cancel"
            title="Отмена (Esc)"
            disabled={busy}
            onClick={onCancel}
            className="rounded-md border border-slate-600 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-white/5 hover:text-white disabled:cursor-default disabled:opacity-40"
          >
            Отмена
          </button>
          <button
            type="button"
            data-runtime-confirm="confirm"
            title="Обновить (Ctrl+Enter)"
            disabled={busy}
            onClick={onConfirm}
            className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-500 disabled:cursor-default disabled:opacity-50"
          >
            Обновить
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Мини-диалог подтверждения обновления. Открывается через
 * `useRuntimeStore.requestUpdate` (кнопка «Обновить версию» в Help → About).
 */
export function RuntimeConfirmDialog() {
  const confirmRelease = useRuntimeStore((s) => s.confirmRelease);
  const overlayPhase = useRuntimeStore(getRuntimeOverlayPhase);
  const actionPending = useRuntimeStore((s) => s.actionPending);
  const cancelUpdate = useRuntimeStore((s) => s.cancelUpdate);
  const confirmUpdate = useRuntimeStore((s) => s.confirmUpdate);

  const open = confirmRelease !== null && overlayPhase === null;

  if (!open || !confirmRelease) return null;

  return (
    <RuntimeConfirmDialogContent
      key={confirmRelease.id}
      release={confirmRelease}
      busy={actionPending}
      onCancel={cancelUpdate}
      onConfirm={confirmUpdate}
    />
  );
}
