import { useEffect } from 'react';
import { RefreshCw } from 'lucide-react';
import { formatBuiltAt, shortCommit } from '../format';
import { getRuntimeOverlayPhase, useRuntimeStore } from '../store';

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

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        cancelUpdate();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, cancelUpdate]);

  if (!open || !confirmRelease) return null;

  return (
    <div
      className="fixed inset-0 z-[190] flex items-center justify-center bg-black/45 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) cancelUpdate();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="runtime-confirm-title"
        data-runtime-confirm="dialog"
        className="w-[min(440px,92vw)] rounded-xl border border-slate-700 bg-[#2b2d30] p-4 shadow-2xl"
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
              {confirmRelease.id}
            </span>
          </div>
          <div className="flex gap-2">
            <span className="w-20 shrink-0 text-slate-500">Коммит</span>
            <span
              className="min-w-0 break-all font-mono text-slate-200"
              title={confirmRelease.commit || undefined}
            >
              {shortCommit(confirmRelease.commit)}
            </span>
          </div>
          <div className="flex gap-2">
            <span className="w-20 shrink-0 text-slate-500">Сборка</span>
            <span className="min-w-0 text-slate-200">
              {formatBuiltAt(confirmRelease.builtAt)}
            </span>
          </div>
        </div>

        <p className="mb-4 text-xs leading-relaxed text-slate-400">
          Backend будет перезапущен на новую версию, а страница автоматически
          перезагрузится после успешного применения. Текущие запросы могут прерваться.
        </p>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            data-runtime-confirm="cancel"
            disabled={actionPending}
            onClick={cancelUpdate}
            className="rounded-md border border-slate-600 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-white/5 hover:text-white disabled:cursor-default disabled:opacity-40"
          >
            Отмена
          </button>
          <button
            type="button"
            data-runtime-confirm="confirm"
            disabled={actionPending}
            onClick={confirmUpdate}
            className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-500 disabled:cursor-default disabled:opacity-50"
          >
            Обновить
          </button>
        </div>
      </div>
    </div>
  );
}
