/** Режим отображения дерева/списка спецификации и задач (сайдбар Alt+3 и SpecPicker). */
export type SpecViewMode = 'all' | 'spec' | 'tasks';

export const SPEC_VIEW_MODES: readonly SpecViewMode[] = ['all', 'spec', 'tasks'];

export function isSpecViewMode(value: unknown): value is SpecViewMode {
  return value === 'all' || value === 'spec' || value === 'tasks';
}

export function cycleSpecViewMode(
  current: SpecViewMode,
  direction: 'prev' | 'next',
): SpecViewMode {
  const currentIndex = SPEC_VIEW_MODES.indexOf(current);
  const step = direction === 'next' ? 1 : -1;
  return SPEC_VIEW_MODES[
    (currentIndex + step + SPEC_VIEW_MODES.length) % SPEC_VIEW_MODES.length
  ];
}
