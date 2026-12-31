import type { RuntimeRelease } from './types';

/**
 * Порядок релизов, синхронный с `compareReleasesDesc` в `scripts/runtime.mjs`:
 * новые первыми; при равном или невалидном `builtAt` — по `id` desc.
 */
export function compareReleasesDesc(a: RuntimeRelease, b: RuntimeRelease): number {
  const ta = Date.parse(a.builtAt || '');
  const tb = Date.parse(b.builtAt || '');
  const va = Number.isNaN(ta) ? 0 : ta;
  const vb = Number.isNaN(tb) ? 0 : tb;
  if (va !== vb) return vb - va;
  return String(b.id).localeCompare(String(a.id));
}

/** Релиз строго новее активного по правилам сортировки супервизора. */
export function isReleaseNewer(
  release: RuntimeRelease,
  active: RuntimeRelease | null | undefined,
): boolean {
  if (!active) return true;
  return compareReleasesDesc(release, active) < 0;
}

/**
 * Выбирает самый новый готовый релиз строго новее активного.
 * Более старые или равные активному релизы обновлением не считаются.
 */
export function selectAvailableUpdate(
  active: RuntimeRelease | null | undefined,
  available: readonly RuntimeRelease[],
): RuntimeRelease | null {
  let best: RuntimeRelease | null = null;
  for (const release of available) {
    if (!isReleaseNewer(release, active)) continue;
    if (!best || compareReleasesDesc(release, best) < 0) best = release;
  }
  return best;
}
