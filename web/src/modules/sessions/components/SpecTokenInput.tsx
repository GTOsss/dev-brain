import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  removeSpecTokenOccurrences,
  splitSpecSegments,
  type SpecPathChip,
} from '@/shared/specPaths';
import { useTasksStore } from '@/modules/tasks/store';
import { collectTransferFiles } from '../attachments';

const MAX_INPUT_HEIGHT = 200;
const GHOST_CARET_ATTR = 'data-spec-ghost-caret';

const FOLDER_ICON_PATHS =
  '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>';
const FILE_ICON_PATHS =
  '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>';
const TASK_ICON_PATHS =
  '<rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>';
const LOADER_ICON_PATHS = '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>';
const BRANCH_ICON_PATHS =
  '<line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>';
const CHECK_ICON_PATHS = '<path d="M20 6 9 17l-5-5"/>';

export interface SpecTokenInputHandle {
  /** Текущая (или последняя сохранённая) позиция курсора в тексте черновика. */
  getCaretOffset(): number;
  /** Задаёт позицию курсора; визуально применится после обновления value. */
  setCaretOffset(offset: number): void;
  /** Переводит фокус в поле и ставит курсор в конец текста. */
  focusAtEnd(): void;
  /** Переводит фокус в поле и ставит курсор по смещению в тексте. */
  focusAtOffset(offset: number): void;
}

interface SpecTokenInputProps {
  value: string;
  onChange: (value: string) => void;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  onFocus?: () => void;
  onBlur?: () => void;
  /** Файлы из буфера обмена или перетаскивания на поле ввода. */
  onAttachFiles?: (files: File[]) => void;
}

function isGhostCaret(node: Node): boolean {
  return (
    node instanceof HTMLElement && node.hasAttribute(GHOST_CARET_ATTR)
  );
}

function isChipElement(node: Node): node is HTMLElement {
  return (
    node instanceof HTMLElement && node.hasAttribute('data-spec-token')
  );
}

function createSpecIcon(
  kind: 'folder' | 'file' | 'task' | 'loader' | 'branch' | 'check',
  className?: string,
): Element {
  const wrapper = document.createElement('span');
  const paths =
    kind === 'folder'
      ? FOLDER_ICON_PATHS
      : kind === 'task'
        ? TASK_ICON_PATHS
        : kind === 'loader'
          ? LOADER_ICON_PATHS
          : kind === 'branch'
            ? BRANCH_ICON_PATHS
            : kind === 'check'
              ? CHECK_ICON_PATHS
              : FILE_ICON_PATHS;
  wrapper.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const svg = wrapper.firstElementChild;
  if (!svg) return document.createElement('span');
  if (className) svg.classList.add(className);
  return svg;
}

interface TaskChipInfo {
  title: string;
  status: string | null;
  executingSessionTitle: string | null;
  worktreeDoneBranch: string | null;
  worktreeDoneSessionId: string | null;
  worktreeDoneSessionTitle: string | null;
}

function resolveTaskChipInfo(chip: SpecPathChip): TaskChipInfo | null {
  const tasks = useTasksStore.getState().tasks;
  const match = tasks.find(
    (task) => `/${task.path}` === chip.token || task.path === chip.relativePath,
  );
  if (!match) return null;
  const worktreeDone =
    match.status !== 'done' && match.status !== 'in-progress' && match.worktreeDone
      ? match.worktreeDone
      : null;
  return {
    title: match.title || match.id,
    status: match.status,
    executingSessionTitle: match.executingSession
      ? match.executingSession.title || match.executingSession.id
      : null,
    worktreeDoneBranch: worktreeDone?.branch ?? null,
    worktreeDoneSessionId: worktreeDone?.sessionId ?? null,
    worktreeDoneSessionTitle: worktreeDone
      ? worktreeDone.sessionTitle || worktreeDone.sessionId
      : null,
  };
}

function buildChipElement(chip: SpecPathChip): HTMLSpanElement {
  const el = document.createElement('span');
  const taskInfo = chip.kind === 'task' ? resolveTaskChipInfo(chip) : null;
  const inProgress = taskInfo?.status === 'in-progress';
  const worktreeDone = Boolean(taskInfo?.worktreeDoneSessionId);
  el.className = chip.kind === 'task' ? 'spec-chip spec-chip-task' : 'spec-chip';
  if (inProgress) el.classList.add('spec-chip-in-progress');
  if (worktreeDone) el.classList.add('spec-chip-worktree-done');
  el.contentEditable = 'false';
  el.dataset.specToken = chip.token;
  el.dataset.specTokenKind = chip.kind;
  if (chip.kind === 'task' && taskInfo?.status) {
    el.dataset.taskStatus = taskInfo.status;
  }
  if (worktreeDone && taskInfo?.worktreeDoneSessionId) {
    el.dataset.taskWorktreeDone = 'true';
    el.dataset.taskWorktreeDoneSession = taskInfo.worktreeDoneSessionId;
  }
  const labelText = chip.kind === 'task' ? taskInfo?.title || chip.label : chip.label;
  el.title =
    chip.kind === 'task'
      ? inProgress
        ? `${chip.relativePath} — в работе${
            taskInfo?.executingSessionTitle ? `: ${taskInfo.executingSessionTitle}` : ''
          }`
        : worktreeDone && taskInfo
          ? `${chip.relativePath} — готово в отдельной ветке ${taskInfo.worktreeDoneBranch}: выполнила AI-сессия «${taskInfo.worktreeDoneSessionTitle}» (${taskInfo.worktreeDoneSessionId}). Ветка ещё не вмержена.`
          : chip.relativePath
      : chip.relativePath;

  if (chip.kind === 'task') {
    if (inProgress) {
      el.appendChild(createSpecIcon('loader'));
    } else if (worktreeDone) {
      el.appendChild(createSpecIcon('branch'));
      el.appendChild(createSpecIcon('check', 'spec-chip-worktree-check'));
    } else {
      el.appendChild(createSpecIcon('task'));
    }
  } else if (chip.directoryLabel) {
    const dir = document.createElement('span');
    dir.className = 'spec-chip-dir';
    dir.title = `Раздел: ${chip.directoryLabel}`;
    dir.appendChild(createSpecIcon('folder'));
    const dirText = document.createElement('span');
    dirText.className = 'spec-chip-text';
    dirText.textContent = chip.directoryLabel;
    dir.appendChild(dirText);
    el.appendChild(dir);

    const sep = document.createElement('span');
    sep.className = 'spec-chip-sep';
    sep.textContent = '/';
    el.appendChild(sep);

    el.appendChild(createSpecIcon('file'));
  } else {
    el.appendChild(createSpecIcon(chip.isDirectory ? 'folder' : 'file'));
  }

  const label = document.createElement('span');
  label.className = 'spec-chip-text';
  label.textContent = labelText;
  el.appendChild(label);

  const remove = document.createElement('span');
  remove.className = 'spec-chip-remove';
  remove.dataset.specChipRemove = 'true';
  remove.setAttribute('role', 'button');
  remove.setAttribute('aria-label', `Убрать ${labelText}`);
  remove.title = `Убрать ${labelText}`;
  remove.textContent = '×';
  el.appendChild(remove);

  return el;
}

function renderEditorContent(editor: HTMLElement, value: string) {
  editor.replaceChildren();
  for (const segment of splitSpecSegments(value)) {
    if (segment.type === 'text') {
      if (segment.text) {
        editor.appendChild(document.createTextNode(segment.text));
      }
    } else {
      editor.appendChild(buildChipElement(segment.chip));
    }
  }
}

function serializeNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue ?? '';
  if (!(node instanceof HTMLElement)) return '';
  if (node.hasAttribute(GHOST_CARET_ATTR)) return '';
  if (node.hasAttribute('data-spec-token')) {
    return node.getAttribute('data-spec-token') ?? '';
  }
  if (node.tagName === 'BR') return '\n';
  let out = '';
  for (const child of Array.from(node.childNodes)) {
    out += serializeNode(child);
  }
  return out;
}

function serializeEditor(editor: HTMLElement): string {
  const children = Array.from(editor.childNodes);
  if (
    children.length === 1 &&
    children[0] instanceof HTMLElement &&
    children[0].tagName === 'BR'
  ) {
    return '';
  }
  let out = '';
  for (const child of children) {
    out += serializeNode(child);
  }
  return out;
}

function removeGhostCaret(editor: HTMLElement) {
  for (const ghost of Array.from(
    editor.querySelectorAll<HTMLElement>(`[${GHOST_CARET_ATTR}]`),
  )) {
    ghost.remove();
  }
}

interface DomPoint {
  node: Node;
  offset: number;
}

function childIndex(node: Node): number {
  return Array.prototype.indexOf.call(node.parentNode?.childNodes ?? [], node);
}

function locateOffsetInContainer(
  container: Node,
  offset: number,
): DomPoint {
  let remaining = Math.max(0, offset);
  const children = Array.from(container.childNodes);
  for (const child of children) {
    if (isGhostCaret(child)) continue;
    if (child.nodeType === Node.TEXT_NODE) {
      const len = (child.nodeValue ?? '').length;
      if (remaining <= len) return { node: child, offset: remaining };
      remaining -= len;
      continue;
    }
    if (isChipElement(child)) {
      const len = (child.getAttribute('data-spec-token') ?? '').length;
      if (remaining === 0) {
        return { node: container, offset: childIndex(child) };
      }
      if (remaining <= len) {
        return { node: container, offset: childIndex(child) + 1 };
      }
      remaining -= len;
      continue;
    }
    if (child instanceof HTMLElement) {
      const len = serializeNode(child).length;
      if (remaining === 0) {
        return { node: container, offset: childIndex(child) };
      }
      if (remaining <= len) {
        return locateOffsetInContainer(child, remaining);
      }
      remaining -= len;
    }
  }
  return { node: container, offset: children.length };
}

function offsetOfDomPoint(
  editor: HTMLElement,
  node: Node,
  offset: number,
): number | null {
  try {
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.setEnd(node, offset);
    const holder = document.createElement('div');
    holder.appendChild(range.cloneContents());
    return serializeNode(holder).length;
  } catch {
    return null;
  }
}

function readSelectionOffset(editor: HTMLElement): number | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.endContainer)) return null;
  return offsetOfDomPoint(editor, range.endContainer, range.endOffset);
}

function setNativeCaret(editor: HTMLElement, offset: number) {
  const point = locateOffsetInContainer(editor, offset);
  const range = document.createRange();
  range.setStart(point.node, point.offset);
  range.collapse(true);
  const selection = window.getSelection();
  if (!selection) return;
  selection.removeAllRanges();
  selection.addRange(range);
}

function insertGhostCaretAt(editor: HTMLElement, offset: number) {
  removeGhostCaret(editor);
  const textLength = serializeEditor(editor).length;
  if (textLength === 0) return;
  const clamped = Math.max(0, Math.min(offset, textLength));
  const point = locateOffsetInContainer(editor, clamped);
  const ghost = document.createElement('span');
  ghost.className = 'spec-ghost-caret';
  ghost.setAttribute(GHOST_CARET_ATTR, 'true');
  ghost.contentEditable = 'false';
  ghost.setAttribute('aria-hidden', 'true');

  if (point.node.nodeType === Node.TEXT_NODE) {
    const text = point.node as Text;
    const parent = text.parentNode;
    if (!parent) return;
    if (point.offset <= 0) {
      parent.insertBefore(ghost, text);
    } else if (point.offset >= text.length) {
      parent.insertBefore(ghost, text.nextSibling);
    } else {
      const right = text.splitText(point.offset);
      parent.insertBefore(ghost, right);
    }
    return;
  }
  const container = point.node;
  const reference = container.childNodes[point.offset] ?? null;
  container.insertBefore(ghost, reference);
}

function adjustEditorHeight(editor: HTMLElement) {
  editor.style.height = 'auto';
  const nextHeight = Math.min(editor.scrollHeight, MAX_INPUT_HEIGHT);
  editor.style.height = `${nextHeight}px`;
  editor.style.overflowY =
    editor.scrollHeight > MAX_INPUT_HEIGHT ? 'auto' : 'hidden';
}

export const SpecTokenInput = forwardRef<
  SpecTokenInputHandle,
  SpecTokenInputProps
>(function SpecTokenInput(
  {
    value,
    onChange,
    onKeyDown,
    disabled = false,
    placeholder,
    className = '',
    onFocus,
    onBlur,
    onAttachFiles,
  },
  ref,
) {
  const onAttachFilesRef = useRef(onAttachFiles);
  onAttachFilesRef.current = onAttachFiles;
  const editorRef = useRef<HTMLDivElement | null>(null);
  const savedCaretRef = useRef(value.length);
  const lastRenderedValueRef = useRef<string | null>(null);
  const focusedRef = useRef(false);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const applyExternalValue = (nextValue: string) => {
    const editor = editorRef.current;
    if (!editor) return;
    renderEditorContent(editor, nextValue);
    lastRenderedValueRef.current = nextValue;
    savedCaretRef.current = Math.min(
      savedCaretRef.current,
      nextValue.length,
    );
    if (focusedRef.current) {
      setNativeCaret(editor, savedCaretRef.current);
    } else {
      insertGhostCaretAt(editor, savedCaretRef.current);
    }
    adjustEditorHeight(editor);
  };

  useImperativeHandle(
    ref,
    () => ({
      getCaretOffset() {
        const editor = editorRef.current;
        if (!editor) return savedCaretRef.current;
        if (focusedRef.current) {
          const offset = readSelectionOffset(editor);
          if (offset !== null) {
            const clamped = Math.min(offset, serializeEditor(editor).length);
            savedCaretRef.current = clamped;
            return clamped;
          }
        }
        const length = serializeEditor(editor).length;
        savedCaretRef.current = Math.min(savedCaretRef.current, length);
        return savedCaretRef.current;
      },
      setCaretOffset(offset) {
        savedCaretRef.current = Math.max(0, offset);
      },
      focusAtEnd() {
        const editor = editorRef.current;
        if (!editor || disabledRef.current) return;
        editor.focus({ preventScroll: true });
        removeGhostCaret(editor);
        editor.normalize();
        savedCaretRef.current = serializeEditor(editor).length;
        setNativeCaret(editor, savedCaretRef.current);
      },
      focusAtOffset(offset) {
        const editor = editorRef.current;
        if (!editor || disabledRef.current) return;
        editor.focus({ preventScroll: true });
        removeGhostCaret(editor);
        editor.normalize();
        const length = serializeEditor(editor).length;
        savedCaretRef.current = Math.max(0, Math.min(offset, length));
        setNativeCaret(editor, savedCaretRef.current);
        adjustEditorHeight(editor);
      },
    }),
    [],
  );

  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (lastRenderedValueRef.current !== value) {
      applyExternalValue(value);
    } else {
      adjustEditorHeight(editor);
    }
  }, [value]);

  useEffect(() => {
    const handleSelectionChange = () => {
      const editor = editorRef.current;
      if (!editor || !focusedRef.current) return;
      const offset = readSelectionOffset(editor);
      if (offset === null) return;
      savedCaretRef.current = Math.min(
        offset,
        serializeEditor(editor).length,
      );
    };
    document.addEventListener('selectionchange', handleSelectionChange);
    return () =>
      document.removeEventListener('selectionchange', handleSelectionChange);
  }, []);

  const emitFromDom = (): string | null => {
    const editor = editorRef.current;
    if (!editor) return null;
    const caret = readSelectionOffset(editor);
    let nextValue = serializeEditor(editor);
    if (nextValue === '' && editor.childNodes.length > 0) {
      editor.replaceChildren();
      setNativeCaret(editor, 0);
    }
    lastRenderedValueRef.current = nextValue;
    savedCaretRef.current = Math.min(
      caret ?? savedCaretRef.current,
      nextValue.length,
    );
    adjustEditorHeight(editor);
    onChange(nextValue);
    return nextValue;
  };

  const insertPlainTextAtSelection = (text: string) => {
    const editor = editorRef.current;
    if (!editor || disabledRef.current) return;
    let range: Range | null = null;
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0) {
      const candidate = selection.getRangeAt(0);
      if (editor.contains(candidate.commonAncestorContainer)) {
        range = candidate.cloneRange();
      }
    }
    if (!range) {
      const point = locateOffsetInContainer(editor, savedCaretRef.current);
      range = document.createRange();
      range.setStart(point.node, point.offset);
      range.collapse(true);
    }
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    const nextRange = document.createRange();
    nextRange.setStartAfter(node);
    nextRange.collapse(true);
    selection?.removeAllRanges();
    selection?.addRange(nextRange);
    emitFromDom();
  };

  const handleInput = () => {
    emitFromDom();
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (
      event.key === 'Enter' &&
      event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      insertPlainTextAtSelection('\n');
      return;
    }
    onKeyDown?.(event);
  };

  const handlePaste = (event: ReactClipboardEvent<HTMLDivElement>) => {
    if (disabledRef.current) return;
    event.preventDefault();
    // Файлы/скриншоты из буфера прикрепляются вложением; текст из этого же
    // события не вставляем. Обычный текст без файлов вставляется как раньше.
    const files = collectTransferFiles(event.clipboardData);
    if (files.length > 0) {
      onAttachFilesRef.current?.(files);
      return;
    }
    const text = event.clipboardData.getData('text/plain');
    if (!text) return;
    insertPlainTextAtSelection(text.replace(/\r\n?/g, '\n'));
  };

  const handleDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (disabledRef.current) return;
    const files = collectTransferFiles(event.dataTransfer);
    if (files.length > 0) {
      onAttachFilesRef.current?.(files);
    }
  };

  const handleDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    // Разрешаем drop файлов в поле (иначе браузер может открыть файл в окне).
    event.preventDefault();
  };

  const handleMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest('[data-spec-chip-remove="true"]')) {
      event.preventDefault();
    }
  };

  const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const editor = editorRef.current;
    if (!editor || disabledRef.current) return;
    const target = event.target as HTMLElement | null;
    const removeButton = target?.closest<HTMLElement>(
      '[data-spec-chip-remove="true"]',
    );
    if (!removeButton) return;
    const chipEl = removeButton.closest<HTMLElement>('[data-spec-token]');
    const token = chipEl?.getAttribute('data-spec-token');
    if (!token) return;
    event.preventDefault();
    event.stopPropagation();
    const current = serializeEditor(editor);
    const caret =
      readSelectionOffset(editor) ?? savedCaretRef.current;
    const result = removeSpecTokenOccurrences(current, caret, token);
    if (!result.removed) return;
    editor.focus({ preventScroll: true });
    savedCaretRef.current = result.caret;
    onChange(result.value);
  };

  const handleFocus = () => {
    const editor = editorRef.current;
    focusedRef.current = true;
    if (editor) {
      const selectionOffset = readSelectionOffset(editor);
      removeGhostCaret(editor);
      editor.normalize();
      const length = serializeEditor(editor).length;
      if (selectionOffset !== null) {
        savedCaretRef.current = Math.min(selectionOffset, length);
      } else {
        savedCaretRef.current = Math.min(savedCaretRef.current, length);
      }
      setNativeCaret(editor, savedCaretRef.current);
      adjustEditorHeight(editor);
    }
    onFocus?.();
  };

  const handleBlur = () => {
    const editor = editorRef.current;
    focusedRef.current = false;
    if (editor) {
      const offset = readSelectionOffset(editor);
      const length = serializeEditor(editor).length;
      if (offset !== null) {
        savedCaretRef.current = Math.min(offset, length);
      } else {
        savedCaretRef.current = Math.min(savedCaretRef.current, length);
      }
      removeGhostCaret(editor);
      editor.normalize();
      insertGhostCaretAt(editor, savedCaretRef.current);
      adjustEditorHeight(editor);
    }
    onBlur?.();
  };

  return (
    <div
      ref={editorRef}
      data-session-composer="true"
      role="textbox"
      aria-multiline="true"
      aria-label="Сообщение для AI-сессии"
      aria-placeholder={placeholder}
      contentEditable={!disabled}
      suppressContentEditableWarning
      data-placeholder={placeholder}
      onInput={handleInput}
      onKeyDown={handleKeyDown}
      onPaste={handlePaste}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      onMouseDown={handleMouseDown}
      onClick={handleClick}
      onFocus={handleFocus}
      onBlur={handleBlur}
      className={`composer-editor max-h-[200px] min-h-[56px] w-full overflow-y-hidden bg-transparent text-sm leading-6 text-slate-200 outline-none ${
        disabled ? 'cursor-default' : ''
      } ${className}`}
    />
  );
});
