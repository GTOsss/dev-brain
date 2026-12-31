import { ArrowDownToLine } from 'lucide-react';
import { describeRelease } from '../format';
import {
  getRuntimeOverlayPhase,
  useRuntimeStore,
} from '../store';

/**
 * Глобальная кнопка «Обновить версию» в activity bar.
 * Показывается только в runtime-режиме и при наличии готового релиза,
 * отличного от активного (первый элемент `available`).
 */
export function RuntimeUpdateButton() {
  const enabled = useRuntimeStore((s) => s.enabled);
  const latestRelease = useRuntimeStore((s) =>
    s.enabled ? (s.status?.available[0] ?? null) : null,
  );
  const overlayPhase = useRuntimeStore(getRuntimeOverlayPhase);
  const requestUpdate = useRuntimeStore((s) => s.requestUpdate);

  if (!enabled || !latestRelease) return null;

  const title = `Обновить версию: ${describeRelease(latestRelease)}`;

  return (
    <button
      type="button"
      title={title}
      aria-label="Обновить версию"
      data-runtime-update="available"
      data-runtime-release={latestRelease.id}
      disabled={overlayPhase !== null}
      onClick={() => requestUpdate(latestRelease)}
      className="relative flex h-12 w-11 flex-col items-center justify-center gap-0.5 rounded-lg border border-blue-400/40 bg-blue-500/15 px-0.5 text-blue-200 transition hover:border-blue-300/60 hover:bg-blue-500/25 hover:text-white disabled:cursor-default disabled:opacity-50"
    >
      <ArrowDownToLine size={17} />
      <span className="max-w-full truncate text-[8px] font-semibold uppercase leading-none tracking-tight">
        Обновить
      </span>
      <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-blue-400" />
    </button>
  );
}
