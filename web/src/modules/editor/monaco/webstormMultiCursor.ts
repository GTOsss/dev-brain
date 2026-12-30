import type * as Monaco from 'monaco-editor';
import { monaco } from './setup';

export interface MultiCursorState {
  active: boolean;
  count: number;
}

/** Интервал между двумя нажатиями Ctrl, в течение которого включается режим мультикурсора. */
const DOUBLE_CTRL_DELAY_MS = 450;

/** Элементы виджетов внутри редактора, клики по которым не должны добавлять курсоры. */
const EDITOR_WIDGET_SELECTOR = [
  'button',
  'input',
  'textarea',
  'select',
  'a',
  '.monaco-list',
  '.monaco-menu',
  '.find-widget',
  '.suggest-widget',
  '.parameter-hints-widget',
  '.zone-widget',
  '.overflowingContentWidgets',
  '.monaco-hover',
  '.peek-view-widget',
].join(',');

function isPrimaryModifierKey(event: KeyboardEvent): boolean {
  const isMac =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  if (event.code === 'ControlLeft' || event.code === 'ControlRight' || event.key === 'Control') {
    return true;
  }
  return (
    isMac &&
    (event.code === 'MetaLeft' || event.code === 'MetaRight' || event.key === 'Meta')
  );
}

function isModifierOnly(event: KeyboardEvent): boolean {
  return (
    event.key === 'Control' ||
    event.key === 'Meta' ||
    event.key === 'Shift' ||
    event.key === 'Alt'
  );
}

/**
 * Мультикурсор в логике WebStorm (см. `.spec/5-редактор/5-1-редактор-кода.md`):
 * - двойное нажатие Ctrl включает режим мультикурсора;
 * - в режиме ↑/↓ клонируют курсоры выше/ниже (в т.ч. при удержании второго Ctrl);
 * - в режиме обычный клик по тексту ставит дополнительный курсор (повторный клик по
 *   существующему курсору убирает его);
 * - Esc выходит из режима и оставляет один курсор (лишние убирает Monaco);
 * - любая другая клавиша выходит из режима, но применяется ко всем курсорам;
 * - Alt+Click (встроенный `multiCursorModifier: 'alt'`) добавляет/убирает курсор
 *   в любой момент без режима.
 */
export function installWebStormMultiCursor(
  editor: Monaco.editor.IStandaloneCodeEditor,
  onStateChange?: (state: MultiCursorState) => void,
): Monaco.IDisposable {
  // `getDomNode()` у Monaco возвращает null, пока к редактору не привязана модель
  // (в `EditorArea` редактор создаётся с `model: null`). Контейнер доступен всегда
  // и ловит capture-события от редактора и его текстового поля.
  const domNode = editor.getContainerDomNode();
  if (!domNode) return { dispose: () => undefined };

  let active = false;
  let lastCtrlDownAt = 0;

  const getCount = () => Math.max(1, editor.getSelections()?.length ?? 1);
  const notify = () => onStateChange?.({ active, count: getCount() });

  const setActive = (next: boolean) => {
    if (active === next) {
      notify();
      return;
    }
    active = next;
    notify();
  };

  const addOrToggleCaretAt = (position: { lineNumber: number; column: number }) => {
    const selections = editor.getSelections() ?? [];
    const sameCaret = (selection: Monaco.ISelection) =>
      selection.selectionStartLineNumber === selection.positionLineNumber &&
      selection.selectionStartColumn === selection.positionColumn &&
      selection.selectionStartLineNumber === position.lineNumber &&
      selection.selectionStartColumn === position.column;

    const existingIndex = selections.findIndex(sameCaret);
    if (existingIndex !== -1) {
      if (selections.length > 1) {
        editor.setSelections(selections.filter((_, index) => index !== existingIndex));
      }
      return;
    }

    editor.setSelections([
      ...selections,
      new monaco.Selection(
        position.lineNumber,
        position.column,
        position.lineNumber,
        position.column,
      ),
    ]);
  };

  const onMouseDown = (event: MouseEvent) => {
    if (!active || event.button !== 0 || event.defaultPrevented) return;
    // Alt+Click и другие модификаторы оставляем Monaco (Alt+Click — его штатный мультикурсор).
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const targetElement = event.target instanceof Element ? event.target : null;
    if (!targetElement?.closest('.monaco-editor .lines-content')) return;
    if (targetElement.closest(EDITOR_WIDGET_SELECTOR)) return;

    const target = editor.getTargetAtClientPoint(event.clientX, event.clientY);
    const position = target?.position;
    if (!position) return;

    event.preventDefault();
    event.stopPropagation();
    addOrToggleCaretAt(position);
    editor.focus();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing || !editor.hasTextFocus()) return;

    if (isPrimaryModifierKey(event)) {
      if (event.repeat) return;
      const now =
        event.timeStamp > 0
          ? event.timeStamp
          : typeof performance !== 'undefined'
            ? performance.now()
            : Date.now();
      if (lastCtrlDownAt > 0 && now - lastCtrlDownAt <= DOUBLE_CTRL_DELAY_MS) {
        lastCtrlDownAt = 0;
        event.preventDefault();
        setActive(true);
        return;
      }
      lastCtrlDownAt = now;
      return;
    }

    // Любая другая клавиша между двумя Ctrl сбрасывает распознавание двойного нажатия.
    lastCtrlDownAt = 0;

    if (!active) return;

    if (event.key === 'Escape' || event.code === 'Escape') {
      // Выходим из режима; Monaco по Esc сам уберёт дополнительные курсоры.
      setActive(false);
      return;
    }

    const isUp = event.key === 'ArrowUp' || event.code === 'ArrowUp';
    const isDown = event.key === 'ArrowDown' || event.code === 'ArrowDown';
    if (isUp || isDown) {
      if (event.shiftKey || event.altKey || event.metaKey) {
        setActive(false);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      editor.trigger(
        'dev-brain.multicursor',
        isUp ? 'editor.action.insertCursorAbove' : 'editor.action.insertCursorBelow',
        null,
      );
      return;
    }

    if (isModifierOnly(event)) return;

    // Уходим из режима, но событие идёт в Monaco: ввод применяется ко всем курсорам.
    setActive(false);
  };

  domNode.addEventListener('keydown', onKeyDown, true);
  domNode.addEventListener('mousedown', onMouseDown, true);

  const selectionDisposable = editor.onDidChangeCursorSelection(() => notify());
  const blurDisposable = editor.onDidBlurEditorText(() => {
    lastCtrlDownAt = 0;
    if (active) setActive(false);
    else notify();
  });
  const modelDisposable = editor.onDidChangeModel(() => {
    lastCtrlDownAt = 0;
    if (active) setActive(false);
    else notify();
  });

  notify();

  return {
    dispose() {
      domNode.removeEventListener('keydown', onKeyDown, true);
      domNode.removeEventListener('mousedown', onMouseDown, true);
      selectionDisposable.dispose();
      blurDisposable.dispose();
      modelDisposable.dispose();
    },
  };
}
