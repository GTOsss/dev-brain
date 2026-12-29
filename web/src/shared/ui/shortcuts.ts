/**
 * Ctrl+Alt+A (как в WebStorm) — добавить в индекс.
 *
 * Проверяем и физический код клавиши, и символ: на русской раскладке
 * пользователь может нажать клавишу с кириллической «А» (физически KeyF)
 * или «Ф» (физически KeyA), и тогда event.key будет «а» / «ф».
 */
export function isStageToIndexShortcut(event: KeyboardEvent): boolean {
  if (!(event.ctrlKey || event.metaKey) || !event.altKey || event.shiftKey) {
    return false;
  }
  if (event.code === 'KeyA') return true;
  const key = event.key.toLowerCase();
  return key === 'a' || key === 'а' || key === 'ф';
}

/**
 * Ctrl+Shift+C (как в WebStorm) — скопировать относительный путь
 * выбранного файла или папки.
 *
 * Как и для Ctrl+Alt+A, учитываем физический код клавиши: на русской
 * раскладке KeyC даёт кириллическую «с».
 */
export function isCopyRelativePathShortcut(event: KeyboardEvent): boolean {
  if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey) {
    return false;
  }
  if (event.code === 'KeyC') return true;
  const key = event.key.toLowerCase();
  return key === 'c' || key === 'с';
}

export type FoldAllCommand = 'expand-all' | 'collapse-all';

/**
 * WebStorm Expand All / Collapse All:
 * Ctrl+Shift+Numpad + / Ctrl+Shift+= и Ctrl+Shift+Numpad - / Ctrl+Shift+-.
 */
export function getFoldAllShortcut(event: KeyboardEvent): FoldAllCommand | null {
  if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey) {
    return null;
  }
  if (
    event.code === 'NumpadAdd' ||
    event.code === 'Equal' ||
    event.key === '+' ||
    event.key === '='
  ) {
    return 'expand-all';
  }
  if (
    event.code === 'NumpadSubtract' ||
    event.code === 'Minus' ||
    event.key === '-' ||
    event.key === '_'
  ) {
    return 'collapse-all';
  }
  return null;
}
