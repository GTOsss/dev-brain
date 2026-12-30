import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

/**
 * Shift+стрелки / Shift+PageUp/PageDown прокручивают превью (Markdown/исходник),
 * не перемещая курсор по дереву. Возвращает `true`, если событие обработано.
 */
export function scrollPreviewWithShiftKey(
  event: ReactKeyboardEvent<HTMLElement>,
  scroller: HTMLElement | null,
): boolean {
  if (!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
  const key = event.key;
  if (
    key !== 'ArrowUp' &&
    key !== 'ArrowDown' &&
    key !== 'ArrowLeft' &&
    key !== 'ArrowRight' &&
    key !== 'PageUp' &&
    key !== 'PageDown'
  ) {
    return false;
  }
  const target = event.target as HTMLElement | null;
  if (target?.closest('input, textarea')) return false;
  if (!scroller) return false;
  event.preventDefault();
  event.stopPropagation();
  const lineStep = 48;
  const pageStep = Math.max(120, Math.round(scroller.clientHeight * 0.85));
  switch (key) {
    case 'ArrowUp':
      scroller.scrollTop -= lineStep;
      break;
    case 'ArrowDown':
      scroller.scrollTop += lineStep;
      break;
    case 'ArrowLeft':
      scroller.scrollLeft -= lineStep;
      break;
    case 'ArrowRight':
      scroller.scrollLeft += lineStep;
      break;
    case 'PageUp':
      scroller.scrollTop -= pageStep;
      break;
    case 'PageDown':
      scroller.scrollTop += pageStep;
      break;
  }
  return true;
}
