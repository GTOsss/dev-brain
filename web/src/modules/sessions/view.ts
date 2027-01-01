/** Режим отображения панели «AI-сессии» (`Alt+2`). */
export type AiSessionsViewMode = 'attention' | 'all' | 'archive';

export const AI_SESSIONS_VIEW_MODES: readonly AiSessionsViewMode[] = [
  'attention',
  'all',
  'archive',
];

export function isAiSessionsViewMode(value: unknown): value is AiSessionsViewMode {
  return value === 'attention' || value === 'all' || value === 'archive';
}

export function cycleAiSessionsViewMode(
  current: AiSessionsViewMode,
  direction: 'prev' | 'next',
): AiSessionsViewMode {
  const currentIndex = AI_SESSIONS_VIEW_MODES.indexOf(current);
  const step = direction === 'next' ? 1 : -1;
  return AI_SESSIONS_VIEW_MODES[
    (currentIndex + step + AI_SESSIONS_VIEW_MODES.length) % AI_SESSIONS_VIEW_MODES.length
  ];
}
