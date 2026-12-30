export type ListPageDirection = 'up' | 'down';

/**
 * Размер страницы для PageUp/PageDown в списке или дереве (как в WebStorm):
 * число видимых строк вьюпорта минус одна строка перекрытия, чтобы при
 * перелистывании сохранялся контекст.
 */
export function getListPageStep(
  container: HTMLElement | null,
  referenceRow: HTMLElement | null | undefined,
  fallbackRowHeight = 24,
): number {
  if (!container) return 1;
  const viewportHeight = container.clientHeight;
  if (viewportHeight <= 0) return 1;
  const rowHeight = referenceRow?.getBoundingClientRect().height || fallbackRowHeight;
  if (rowHeight <= 0) return 1;
  const visibleRows = Math.floor(viewportHeight / rowHeight);
  return Math.max(1, visibleRows - 1);
}

export function getPageTargetIndex(
  direction: ListPageDirection,
  currentIndex: number,
  itemCount: number,
  pageStep: number,
): number {
  if (itemCount <= 0) return -1;
  const step = Math.max(1, pageStep);
  if (currentIndex < 0) return direction === 'down' ? 0 : itemCount - 1;
  if (direction === 'down') return Math.min(itemCount - 1, currentIndex + step);
  return Math.max(0, currentIndex - step);
}

export type ListNavigationKey =
  | 'ArrowDown'
  | 'ArrowUp'
  | 'PageDown'
  | 'PageUp'
  | 'Home'
  | 'End';

export function getListNavigationKey(key: string): ListNavigationKey | null {
  if (
    key === 'ArrowDown' ||
    key === 'ArrowUp' ||
    key === 'PageDown' ||
    key === 'PageUp' ||
    key === 'Home' ||
    key === 'End'
  ) {
    return key;
  }
  return null;
}

/** Целевой индекс при навигации стрелками/PageUp/PageDown/Home/End в списке или дереве. */
export function getListNavigationTargetIndex(options: {
  key: ListNavigationKey;
  currentIndex: number;
  itemCount: number;
  container: HTMLElement | null;
  referenceRow: HTMLElement | null | undefined;
}): number {
  const { key, currentIndex, itemCount, container, referenceRow } = options;
  if (itemCount <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return itemCount - 1;
  if (key === 'PageDown' || key === 'PageUp') {
    const pageStep = getListPageStep(container, referenceRow ?? null);
    return getPageTargetIndex(
      key === 'PageDown' ? 'down' : 'up',
      currentIndex,
      itemCount,
      pageStep,
    );
  }
  if (currentIndex < 0) return key === 'ArrowDown' ? 0 : itemCount - 1;
  const delta = key === 'ArrowDown' ? 1 : -1;
  return Math.min(itemCount - 1, Math.max(0, currentIndex + delta));
}
