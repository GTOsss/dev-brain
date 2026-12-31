import { AlertTriangle, X } from 'lucide-react';
import { getRuntimeOverlayPhase, getVisibleRuntimeError, useRuntimeStore } from '../store';

/**
 * Сообщение об ошибке применения/отката релиза (`actionError`,
 * `lastApply.ok === false`, `phase: failed`). Закрывается пользователем.
 */
export function RuntimeErrorNotice() {
  const message = useRuntimeStore(getVisibleRuntimeError);
  const overlayPhase = useRuntimeStore(getRuntimeOverlayPhase);
  const dismissError = useRuntimeStore((s) => s.dismissError);

  if (!message || overlayPhase) return null;

  return (
    <div
      role="alert"
      data-runtime-error="true"
      className="fixed bottom-6 right-6 z-[180] flex w-[min(420px,92vw)] items-start gap-2 rounded-lg border border-red-500/50 bg-[#2b2d30] px-3 py-2.5 text-xs text-red-200 shadow-2xl"
    >
      <AlertTriangle size={15} className="mt-0.5 shrink-0 text-red-400" />
      <div className="min-w-0 flex-1">
        <div className="font-semibold text-red-200">Не удалось обновить версию</div>
        <div className="mt-0.5 break-words leading-relaxed text-red-200/90">{message}</div>
      </div>
      <button
        type="button"
        title="Закрыть"
        aria-label="Закрыть сообщение об ошибке"
        data-runtime-error-dismiss="true"
        onClick={dismissError}
        className="shrink-0 rounded p-1 text-red-300/80 transition hover:bg-white/10 hover:text-white"
      >
        <X size={14} />
      </button>
    </div>
  );
}
