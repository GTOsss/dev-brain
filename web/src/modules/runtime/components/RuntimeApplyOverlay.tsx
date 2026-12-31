import { useEffect, useRef } from 'react';
import { Loader2 } from 'lucide-react';
import { shortCommit } from '../format';
import { getRuntimeOverlayPhase, useRuntimeStore } from '../store';

/**
 * Блокирующий полноэкранный оверлей применения/отката релиза.
 * Показывается по фазе статуса (`applying`/`rolling_back`) и на время
 * локально запущенного apply; перекрывает и блокирует UI.
 */
export function RuntimeApplyOverlay() {
  const phase = useRuntimeStore(getRuntimeOverlayPhase);
  const status = useRuntimeStore((s) => s.status);
  const pendingReleaseId = useRuntimeStore((s) => s.pendingReleaseId);
  const pendingRelease = useRuntimeStore((s) => s.pendingRelease);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (phase) containerRef.current?.focus({ preventScroll: true });
  }, [phase]);

  if (!phase) return null;

  const target =
    status?.target ??
    pendingRelease ??
    (pendingReleaseId
      ? status?.available.find((release) => release.id === pendingReleaseId) ?? null
      : null);
  const targetId = target?.id ?? pendingReleaseId ?? null;
  const active = status?.active ?? null;

  const isRollback = phase === 'rolling_back';
  const title = isRollback ? 'Откат на предыдущую версию…' : 'Применяется обновление…';

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      aria-busy="true"
      aria-live="assertive"
      tabIndex={-1}
      data-runtime-overlay={phase}
      onKeyDown={(event) => {
        // Удерживаем фокус на оверлее: Tab не должен проваливаться в UI под ним.
        if (event.key === 'Tab') event.preventDefault();
      }}
      className="fixed inset-0 z-[200] flex cursor-wait select-none items-center justify-center bg-[#15161a]/90 p-6 outline-none backdrop-blur-sm"
    >
      <div className="w-[min(460px,92vw)] rounded-xl border border-slate-700 bg-[#2b2d30] p-5 text-center shadow-2xl">
        <Loader2 size={30} className="mx-auto mb-3 animate-spin text-blue-400" />
        <div className="text-base font-semibold text-slate-100">{title}</div>
        <div className="mt-1 text-xs text-slate-400">
          {isRollback
            ? 'Новый релиз не прошёл проверку — возвращаем предыдущую версию.'
            : 'Backend перезапускается. Не закрывайте окно до завершения.'}
        </div>

        <div className="mt-4 space-y-1.5 rounded-md border border-slate-700/70 bg-[#1e1f22] px-3 py-2 text-left text-xs">
          <div className="flex gap-2">
            <span className="w-28 shrink-0 text-slate-500">Целевой релиз</span>
            <span className="min-w-0 break-all font-mono text-slate-200">
              {target
                ? `${target.id}${target.commit ? ` · ${shortCommit(target.commit)}` : ''}`
                : targetId ?? '—'}
            </span>
          </div>
          <div className="flex gap-2">
            <span className="w-28 shrink-0 text-slate-500">Текущий релиз</span>
            <span className="min-w-0 break-all font-mono text-slate-300">
              {active
                ? `${active.id}${active.commit ? ` · ${shortCommit(active.commit)}` : ''}`
                : '—'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
