import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  type CSSProperties,
} from 'react';
import type * as Monaco from 'monaco-editor';
import { applyEditorTheme, monaco } from '@/modules/editor/monaco/setup';
import { useEditorStore } from '@/modules/editor/store';
import type { WorktreeConflictFileDetails } from '@/shared/types';
import {
  blockSignature,
  parseConflictBlocks,
  type ParsedConflictBlock,
} from '@/modules/sessions/conflictMarkers';

export interface WorktreeConflictPanesHandle {
  acceptBlock: (index: number, side: 'ours' | 'theirs') => void;
  replaceResult: (text: string) => void;
  getResultValue: () => string;
  getBlocks: () => ParsedConflictBlock[];
  revealBlock: (index: number) => void;
}

export type ConflictChangeSource = 'user' | 'accept-block' | 'replace' | 'sync';

interface WorktreeConflictPanesProps {
  conflictId: string;
  file: WorktreeConflictFileDetails;
  baseBranch: string;
  branch: string;
  activeBlockIndex: number;
  onActiveBlockChange: (index: number) => void;
  onResultChange: (
    value: string,
    blocks: ParsedConflictBlock[],
    source: ConflictChangeSource,
  ) => void;
  onBlockAccepted?: (signature: string, replacement: string) => void;
  onSaveRequest: () => void;
}

function languageIdFromPath(filePath: string): string {
  const lower = filePath.toLowerCase();
  const name = lower.split('/').pop() ?? lower;
  if (lower.endsWith('.tsx')) return 'typescriptreact';
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) {
    return 'typescript';
  }
  if (lower.endsWith('.jsx')) return 'javascriptreact';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return 'javascript';
  }
  if (lower.endsWith('.jsonc') || name === 'tsconfig.json') return 'jsonc';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
  if (lower.endsWith('.css') || lower.endsWith('.scss') || lower.endsWith('.less')) {
    return 'css';
  }
  if (lower.endsWith('.html') || lower.endsWith('.htm') || lower.endsWith('.vue')) {
    return 'html';
  }
  if (lower.endsWith('.xml') || lower.endsWith('.svg')) return 'xml';
  if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml';
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.java')) return 'java';
  if (lower.endsWith('.cs')) return 'csharp';
  if (lower.endsWith('.go')) return 'go';
  if (lower.endsWith('.rs')) return 'rust';
  if (lower.endsWith('.sql')) return 'sql';
  if (lower.endsWith('.sh') || lower.endsWith('.bash')) return 'shell';
  return 'plaintext';
}

interface ContentWidgetEntry {
  widget: Monaco.editor.IContentWidget;
  dom: HTMLElement;
}

const CONFLICT_STYLES = `
.monaco-editor .wt-conflict-line {
  background: rgba(239, 68, 68, 0.16);
}
.monaco-editor .wt-conflict-line-active {
  background: rgba(245, 158, 11, 0.28);
}
.monaco-editor .wt-conflict-side-line {
  background: rgba(59, 130, 246, 0.22);
}
.wt-conflict-widget {
  display: flex;
  gap: 4px;
  padding: 1px 4px;
  border-radius: 4px;
  border: 1px solid rgba(245, 158, 11, 0.55);
  background: #2b2d30;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35);
  z-index: 20;
  pointer-events: auto;
}
.wt-conflict-widget button {
  font-size: 10px;
  line-height: 1.2;
  padding: 2px 6px;
  border-radius: 3px;
  border: 1px solid rgba(148, 163, 184, 0.45);
  background: #1e1f22;
  color: #e2e8f0;
  cursor: pointer;
  white-space: nowrap;
}
.wt-conflict-widget button:hover {
  background: #373a40;
  border-color: rgba(245, 158, 11, 0.85);
}
`;

function editorOptions(
  settings: ReturnType<typeof useEditorStore.getState>['settings'],
  readOnly: boolean,
  ariaLabel?: string,
): Monaco.editor.IStandaloneEditorConstructionOptions {
  return {
    automaticLayout: true,
    readOnly,
    ariaLabel,
    theme: settings.theme,
    fontFamily: settings.fontFamily,
    fontSize: settings.fontSize,
    lineHeight: settings.lineHeight,
    fontLigatures: false,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    renderOverviewRuler: true,
    wordWrap: 'off',
    lineNumbersMinChars: 3,
    folding: false,
    glyphMargin: false,
    renderLineHighlight: readOnly ? 'none' : 'line',
    scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
    guides:
      settings.guides === false
        ? { indentation: false, bracketPairs: false }
        : { indentation: true, bracketPairs: true },
    bracketPairColorization: { enabled: settings.bracketPairColorization !== false },
  };
}

export const WorktreeConflictPanes = forwardRef<
  WorktreeConflictPanesHandle,
  WorktreeConflictPanesProps
>(function WorktreeConflictPanes(
  {
    conflictId,
    file,
    baseBranch,
    branch,
    activeBlockIndex,
    onActiveBlockChange,
    onResultChange,
    onBlockAccepted,
    onSaveRequest,
  },
  ref,
) {
  const leftContainerRef = useRef<HTMLDivElement | null>(null);
  const centerContainerRef = useRef<HTMLDivElement | null>(null);
  const rightContainerRef = useRef<HTMLDivElement | null>(null);
  const leftEditorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const centerEditorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const rightEditorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const blocksRef = useRef<ParsedConflictBlock[]>([]);
  const widgetsRef = useRef<ContentWidgetEntry[]>([]);
  const decorationIdsRef = useRef<string[]>([]);
  const leftDecorationIdsRef = useRef<string[]>([]);
  const rightDecorationIdsRef = useRef<string[]>([]);
  const activeBlockRef = useRef(activeBlockIndex);
  const activeBlockSideRef = useRef<'center' | 'cursor'>('center');
  const sourceRef = useRef<ConflictChangeSource>('user');
  const onResultChangeRef = useRef(onResultChange);
  const onActiveBlockChangeRef = useRef(onActiveBlockChange);
  const onBlockAcceptedRef = useRef(onBlockAccepted);
  const onSaveRequestRef = useRef<(() => void) | null>(null);
  const settings = useEditorStore((state) => state.settings);

  useEffect(() => {
    onResultChangeRef.current = onResultChange;
  }, [onResultChange]);
  useEffect(() => {
    onActiveBlockChangeRef.current = onActiveBlockChange;
  }, [onActiveBlockChange]);
  useEffect(() => {
    onSaveRequestRef.current = onSaveRequest;
  }, [onSaveRequest]);
  useEffect(() => {
    onBlockAcceptedRef.current = onBlockAccepted;
  }, [onBlockAccepted]);
  useEffect(() => {
    activeBlockRef.current = activeBlockIndex;
    updateDecorations(activeBlockIndex);
    if (activeBlockIndex >= 0) {
      revealActiveBlock(activeBlockIndex);
    }
  }, [activeBlockIndex]);

  function clearWidgets(): void {
    const editor = centerEditorRef.current;
    if (!editor) {
      widgetsRef.current = [];
      return;
    }
    for (const entry of widgetsRef.current) {
      try {
        editor.removeContentWidget(entry.widget);
      } catch {
        // ignore
      }
      entry.dom.remove();
    }
    widgetsRef.current = [];
  }

  function updateDecorations(activeIndex: number): void {
    const center = centerEditorRef.current;
    const left = leftEditorRef.current;
    const right = rightEditorRef.current;
    const blocks = blocksRef.current;
    if (!center) return;
    const centerModel = center.getModel();
    if (centerModel) {
      const decorations: Monaco.editor.IModelDeltaDecoration[] = [];
      for (const block of blocks) {
        const endLine = Math.min(block.endLine, centerModel.getLineCount());
        const startLine = Math.min(block.startLine, endLine);
        decorations.push({
          range: new monaco.Range(startLine, 1, endLine, 1),
          options: {
            isWholeLine: true,
            className:
              block.index === activeIndex
                ? 'wt-conflict-line wt-conflict-line-active'
                : 'wt-conflict-line',
          },
        });
      }
      decorationIdsRef.current = center.deltaDecorations(
        decorationIdsRef.current,
        decorations,
      );
    }
    const active = activeIndex >= 0 ? blocks.find((block) => block.index === activeIndex) : null;
    if (left) {
      const leftModel = left.getModel();
      if (leftModel) {
        const decos: Monaco.editor.IModelDeltaDecoration[] = [];
        if (active?.ours) {
          const index = leftModel.getValue().indexOf(active.ours);
          if (index >= 0) {
            const start = leftModel.getPositionAt(index);
            const end = leftModel.getPositionAt(index + active.ours.length);
            decos.push({
              range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
              options: { isWholeLine: true, className: 'wt-conflict-side-line' },
            });
          }
        }
        leftDecorationIdsRef.current = left.deltaDecorations(leftDecorationIdsRef.current, decos);
      }
    }
    if (right) {
      const rightModel = right.getModel();
      if (rightModel) {
        const decos: Monaco.editor.IModelDeltaDecoration[] = [];
        if (active?.theirs) {
          const index = rightModel.getValue().indexOf(active.theirs);
          if (index >= 0) {
            const start = rightModel.getPositionAt(index);
            const end = rightModel.getPositionAt(index + active.theirs.length);
            decos.push({
              range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
              options: { isWholeLine: true, className: 'wt-conflict-side-line' },
            });
          }
        }
        rightDecorationIdsRef.current = right.deltaDecorations(rightDecorationIdsRef.current, decos);
      }
    }
  }

  function revealActiveBlock(index: number): void {
    const blocks = blocksRef.current;
    const active = blocks.find((block) => block.index === index);
    if (!active) return;
    const center = centerEditorRef.current;
    const left = leftEditorRef.current;
    const right = rightEditorRef.current;
    if (center) {
      const model = center.getModel();
      const line = Math.min(active.startLine, model?.getLineCount() ?? active.startLine);
      if (activeBlockSideRef.current === 'center') {
        center.revealLineInCenterIfOutsideViewport(line);
      }
    }
    if (left) {
      const model = left.getModel();
      if (model && active.ours) {
        const offset = model.getValue().indexOf(active.ours);
        if (offset >= 0) {
          const pos = model.getPositionAt(offset);
          left.revealLineInCenterIfOutsideViewport(pos.lineNumber);
        }
      }
    }
    if (right) {
      const model = right.getModel();
      if (model && active.theirs) {
        const offset = model.getValue().indexOf(active.theirs);
        if (offset >= 0) {
          const pos = model.getPositionAt(offset);
          right.revealLineInCenterIfOutsideViewport(pos.lineNumber);
        }
      }
    }
  }

  function renderWidgets(): void {
    clearWidgets();
    const center = centerEditorRef.current;
    if (!center) return;
    for (const block of blocksRef.current) {
      const dom = document.createElement('div');
      dom.className = 'wt-conflict-widget';
      dom.dataset.conflictBlockIndex = String(block.index);
      dom.dataset.conflictBlockStartLine = String(block.startLine);
      const makeButton = (
        label: string,
        action: string,
        side: 'ours' | 'theirs',
        title: string,
      ) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.title = title;
        button.dataset.conflictAction = action;
        button.addEventListener('mousedown', (event) => {
          event.preventDefault();
          event.stopPropagation();
        });
        button.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          applyBlockById(block.index, side);
        });
        return button;
      };
      dom.appendChild(makeButton('Принять слева', 'accept-left', 'ours', 'Заменить конфликтный блок вариантом текущей ветки'));
      dom.appendChild(makeButton('Принять справа', 'accept-right', 'theirs', 'Заменить конфликтный блок вариантом вливаемой ветки'));
      const widget: Monaco.editor.IContentWidget = {
        getId: () => `wt-conflict-block-${conflictId}-${file.path}-${block.index}`,
        getDomNode: () => dom,
        getPosition: () => ({
          position: { lineNumber: Math.max(1, block.startLine), column: 1 },
          preference: [
            monaco.editor.ContentWidgetPositionPreference.ABOVE,
            monaco.editor.ContentWidgetPositionPreference.BELOW,
          ],
        }),
      };
      center.addContentWidget(widget);
      widgetsRef.current.push({ widget, dom });
    }
  }

  function handleModelChange(source: ConflictChangeSource): void {
    const center = centerEditorRef.current;
    const model = center?.getModel();
    if (!center || !model) return;
    const value = model.getValue();
    const blocks = parseConflictBlocks(value);
    blocksRef.current = blocks;
    if (blocks.length === 0) {
      activeBlockRef.current = -1;
    } else if (!blocks.some((block) => block.index === activeBlockRef.current)) {
      activeBlockRef.current = 0;
      onActiveBlockChangeRef.current(0);
    }
    renderWidgets();
    updateDecorations(activeBlockRef.current);
    onResultChangeRef.current(value, blocks, source);
  }

  function applyBlockById(index: number, side: 'ours' | 'theirs'): void {
    const center = centerEditorRef.current;
    const model = center?.getModel();
    if (!center || !model) return;
    const blocks = parseConflictBlocks(model.getValue());
    const block = blocks.find((item) => item.index === index) ?? blocks[index];
    if (!block) return;
    const replacement = side === 'ours' ? block.ours : block.theirs;
    onBlockAcceptedRef.current?.(blockSignature(block), replacement);
    const range = new monaco.Range(
      model.getPositionAt(block.start).lineNumber,
      model.getPositionAt(block.start).column,
      model.getPositionAt(block.end).lineNumber,
      model.getPositionAt(block.end).column,
    );
    sourceRef.current = 'accept-block';
    center.pushUndoStop();
    center.executeEdits('conflict-accept-block', [
      { range, text: replacement, forceMoveMarkers: true },
    ]);
    center.pushUndoStop();
    sourceRef.current = 'user';
    const nextBlocks = parseConflictBlocks(model.getValue());
    blocksRef.current = nextBlocks;
    renderWidgets();
    const nextIndex =
      nextBlocks.length === 0
        ? -1
        : Math.min(block.index, nextBlocks.length - 1);
    activeBlockRef.current = nextIndex;
    onActiveBlockChangeRef.current(nextIndex);
    updateDecorations(nextIndex);
    center.focus();
  }

  function replaceResultValue(text: string): void {
    const center = centerEditorRef.current;
    const model = center?.getModel();
    if (!center || !model) return;
    if (model.getValue() === text) {
      handleModelChange('replace');
      return;
    }
    sourceRef.current = 'replace';
    center.pushUndoStop();
    center.executeEdits('conflict-replace-result', [
      {
        range: model.getFullModelRange(),
        text,
        forceMoveMarkers: true,
      },
    ]);
    center.pushUndoStop();
    sourceRef.current = 'user';
    const blocks = parseConflictBlocks(model.getValue());
    blocksRef.current = blocks;
    activeBlockRef.current = blocks.length > 0 ? 0 : -1;
    onActiveBlockChangeRef.current(activeBlockRef.current);
    renderWidgets();
    updateDecorations(activeBlockRef.current);
  }

  useImperativeHandle(
    ref,
    () => ({
      acceptBlock: (index, side) => applyBlockById(index, side),
      replaceResult: (text) => replaceResultValue(text),
      getResultValue: () => centerEditorRef.current?.getModel()?.getValue() ?? file.result ?? '',
      getBlocks: () => parseConflictBlocks(centerEditorRef.current?.getModel()?.getValue() ?? ''),
      revealBlock: (index) => {
        const blocks = parseConflictBlocks(centerEditorRef.current?.getModel()?.getValue() ?? '');
        blocksRef.current = blocks;
        activeBlockSideRef.current = 'center';
        const target = blocks.find((block) => block.index === index) ?? blocks[0];
        if (!target) return;
        activeBlockRef.current = target.index;
        updateDecorations(target.index);
        revealActiveBlock(target.index);
      },
    }),
    [file.result],
  );

  // Создание трёх независимых моделей/редакторов Monaco для файла.
  useEffect(() => {
    const leftContainer = leftContainerRef.current;
    const centerContainer = centerContainerRef.current;
    const rightContainer = rightContainerRef.current;
    if (!leftContainer || !centerContainer || !rightContainer) return;
    const currentSettings = useEditorStore.getState().settings;
    applyEditorTheme(currentSettings.theme);
    const languageId = languageIdFromPath(file.path);
    const nonce = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const uriBase = `inmemory://worktree-conflict/${conflictId}/${encodeURIComponent(file.path)}/${nonce}`;
    const leftModel = monaco.editor.createModel(file.ours ?? '', languageId, monaco.Uri.parse(`${uriBase}/ours`));
    const rightModel = monaco.editor.createModel(file.theirs ?? '', languageId, monaco.Uri.parse(`${uriBase}/theirs`));
    const resultModel = monaco.editor.createModel(file.result ?? '', languageId, monaco.Uri.parse(`${uriBase}/result`));
    const leftEditor = monaco.editor.create(leftContainer, {
      ...editorOptions(currentSettings, true, `Текущая ветка (${baseBranch})`),
      model: leftModel,
    });
    const centerEditor = monaco.editor.create(centerContainer, {
      ...editorOptions(currentSettings, false, 'Результат'),
      model: resultModel,
    });
    const rightEditor = monaco.editor.create(rightContainer, {
      ...editorOptions(currentSettings, true, `Вливается (${branch})`),
      model: rightModel,
    });
    leftEditorRef.current = leftEditor;
    centerEditorRef.current = centerEditor;
    rightEditorRef.current = rightEditor;
    blocksRef.current = parseConflictBlocks(file.result ?? '');
    activeBlockRef.current = blocksRef.current.length > 0 ? 0 : -1;

    const changeSubscription = resultModel.onDidChangeContent(() => {
      const source = sourceRef.current;
      sourceRef.current = 'user';
      handleModelChange(source);
    });
    const cursorSubscription = centerEditor.onDidChangeCursorPosition((event) => {
      const blocks = blocksRef.current;
      if (blocks.length === 0) return;
      const line = event.position.lineNumber;
      const containing = blocks.find((block) => line >= block.startLine && line <= block.endLine);
      const next = containing ? containing.index : -1;
      if (next !== activeBlockRef.current) {
        activeBlockRef.current = next;
        activeBlockSideRef.current = 'cursor';
        onActiveBlockChangeRef.current(next);
        updateDecorations(next);
        activeBlockSideRef.current = 'center';
      }
    });
    centerEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      onSaveRequestRef.current?.();
    });
    leftEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      onSaveRequestRef.current?.();
    });
    rightEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      onSaveRequestRef.current?.();
    });

    renderWidgets();
    updateDecorations(activeBlockRef.current);
    if (activeBlockRef.current >= 0) {
      revealActiveBlock(activeBlockRef.current);
    }

    return () => {
      changeSubscription.dispose();
      cursorSubscription.dispose();
      clearWidgets();
      leftEditor.dispose();
      centerEditor.dispose();
      rightEditor.dispose();
      leftModel.dispose();
      rightModel.dispose();
      resultModel.dispose();
      leftEditorRef.current = null;
      centerEditorRef.current = null;
      rightEditorRef.current = null;
      decorationIdsRef.current = [];
      leftDecorationIdsRef.current = [];
      rightDecorationIdsRef.current = [];
      blocksRef.current = [];
    };
  }, [conflictId, file.path]);

  // Обновление настроек редактора (тема, шрифт, размер) без пересоздания моделей.
  useEffect(() => {
    const opts = editorOptions(settings, false, 'Результат');
    const roOpts = editorOptions(settings, true);
    if (leftEditorRef.current) {
      leftEditorRef.current.updateOptions({
        ...roOpts,
        ariaLabel: `Текущая ветка (${baseBranch})`,
      });
    }
    if (centerEditorRef.current) centerEditorRef.current.updateOptions(opts);
    if (rightEditorRef.current) {
      rightEditorRef.current.updateOptions({
        ...roOpts,
        ariaLabel: `Вливается (${branch})`,
      });
    }
    applyEditorTheme(settings.theme);
  }, [settings, baseBranch, branch]);

  // Синхронизация результата, пришедшего извне (например, после сохранения/перезагрузки файла).
  useEffect(() => {
    const editor = centerEditorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) return;
    const expected = file.result ?? '';
    if (model.getValue() === expected) return;
    const source = sourceRef.current;
    sourceRef.current = 'sync';
    editor.executeEdits('conflict-sync-result', [
      { range: model.getFullModelRange(), text: expected, forceMoveMarkers: true },
    ]);
    sourceRef.current = source;
  }, [file.result]);

  return (
    <div data-worktree-conflict-panes="true" className="flex min-h-0 flex-1">
      <style>{CONFLICT_STYLES}</style>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col border-r border-slate-700/70">
        <div className="flex shrink-0 items-center gap-1.5 border-b border-slate-700/70 bg-[#25272b] px-2 py-1 text-[11px] font-semibold text-slate-300">
          <span className="truncate" title={`Текущая ветка (${baseBranch})`}>
            Текущая ветка ({baseBranch})
          </span>
        </div>
        <div ref={leftContainerRef} className="min-h-0 flex-1" data-conflict-pane="ours" />
      </div>
      <div className="flex min-h-0 min-w-0 flex-[1.15] flex-col border-r border-slate-700/70">
        <div className="flex shrink-0 items-center gap-1.5 border-b border-slate-700/70 bg-[#25272b] px-2 py-1 text-[11px] font-semibold text-slate-200">
          <span>Результат</span>
        </div>
        <div ref={centerContainerRef} className="min-h-0 flex-1" data-conflict-pane="result" />
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-1.5 border-b border-slate-700/70 bg-[#25272b] px-2 py-1 text-[11px] font-semibold text-slate-300">
          <span className="truncate" title={`Вливается (${branch})`}>
            Вливается ({branch})
          </span>
        </div>
        <div ref={rightContainerRef} className="min-h-0 flex-1" data-conflict-pane="theirs" />
      </div>
    </div>
  );
});
