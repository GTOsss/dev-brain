import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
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
import {
  buildConflictDiffModel,
  combineConflictSides,
  getBlockRangeForSide,
  prepareConflictDiff,
  type ConflictBlockLike,
  type ConflictDiffChunk,
  type ConflictDiffLine,
  type ConflictDiffModel,
  type ConflictDiffSide,
  type ConflictDiffStatic,
  type ConflictLineRange,
} from '../conflictDiff';

export type ConflictBlockAcceptSide = 'ours' | 'theirs' | 'base' | 'both';

export interface WorktreeConflictPanesHandle {
  acceptBlock: (index: number, side: ConflictBlockAcceptSide) => void;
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

type PaneSide = 'base' | 'ours' | 'result' | 'theirs';

const UNCHANGED_CONTEXT_LINES = 3;
const DIFF_DEBOUNCE_MS = 350;
const MAX_DECORATIONS_PER_PANE = 5000;
const PANE_SIDES: PaneSide[] = ['base', 'ours', 'result', 'theirs'];
const DIFF_SIDES: ConflictDiffSide[] = ['base', 'ours', 'theirs', 'result'];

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

const LINE_CLASS: Record<string, string> = {
  added: 'wt-diff-line-added',
  modified: 'wt-diff-line-modified',
  removed: 'wt-diff-line-removed',
  conflict: 'wt-diff-line-conflict',
};
const GUTTER_CLASS: Record<string, string> = {
  added: 'wt-diff-gutter-added',
  modified: 'wt-diff-gutter-modified',
  removed: 'wt-diff-gutter-removed',
  conflict: 'wt-diff-gutter-conflict',
};
const OVERVIEW_COLOR: Record<string, string> = {
  added: '#10b981',
  modified: '#3b82f6',
  removed: '#ef4444',
  conflict: '#f59e0b',
};
const WORD_CLASS: Record<string, string> = {
  added: 'wt-word-added',
  changed: 'wt-word-changed',
  removed: 'wt-word-removed',
};

const CONFLICT_STYLES = `
.monaco-editor .wt-diff-line-added { background: rgba(16, 185, 129, 0.14); }
.monaco-editor .wt-diff-line-modified { background: rgba(59, 130, 246, 0.16); }
.monaco-editor .wt-diff-line-removed { background: rgba(239, 68, 68, 0.15); }
.monaco-editor .wt-diff-line-conflict { background: rgba(245, 158, 11, 0.14); }
.monaco-editor .wt-conflict-active-line { background: rgba(245, 158, 11, 0.30); }
.monaco-editor .wt-conflict-active-side-line { background: rgba(245, 158, 11, 0.24); }
.monaco-editor .wt-word-added { background: rgba(16, 185, 129, 0.42); border-radius: 2px; }
.monaco-editor .wt-word-changed { background: rgba(59, 130, 246, 0.46); border-radius: 2px; }
.monaco-editor .wt-word-removed { background: rgba(239, 68, 68, 0.40); border-radius: 2px; }
.monaco-editor .wt-diff-gutter {
  display: inline-block;
  width: 4px;
  height: 100%;
  margin-left: 2px;
  border-radius: 2px;
}
.monaco-editor .wt-diff-gutter-added { background: #10b981; }
.monaco-editor .wt-diff-gutter-modified { background: #3b82f6; }
.monaco-editor .wt-diff-gutter-removed { background: #ef4444; }
.monaco-editor .wt-diff-gutter-conflict { background: #f59e0b; }
.monaco-editor .wt-diff-gutter-active { background: #fbbf24; box-shadow: 0 0 0 1px rgba(251, 191, 36, 0.45); }
.wt-collapsed-zone {
  display: flex;
  align-items: stretch;
  justify-content: center;
  height: 100%;
  box-sizing: border-box;
  padding: 0 6px;
  background: #23252a;
  border-top: 1px solid rgba(100, 116, 139, 0.22);
  border-bottom: 1px solid rgba(100, 116, 139, 0.22);
}
.wt-collapsed-button {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  padding: 0 4px;
  border: 0;
  background: transparent;
  color: #94a3b8;
  font-family: inherit;
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.wt-collapsed-button:hover { background: rgba(148, 163, 184, 0.12); color: #e2e8f0; }
.wt-diff-spacer { width: 1px; pointer-events: none; }
.wt-conflict-widget {
  display: flex;
  flex-wrap: wrap;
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
.wt-conflict-widget button[data-conflict-action="accept-left"] { border-color: rgba(59, 130, 246, 0.55); }
.wt-conflict-widget button[data-conflict-action="accept-right"] { border-color: rgba(16, 185, 129, 0.55); }
.wt-conflict-widget button[data-conflict-action="accept-base"] { border-color: rgba(148, 163, 184, 0.55); }
.wt-conflict-widget button[data-conflict-action="accept-both"] { border-color: rgba(168, 85, 247, 0.55); }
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
    overviewRulerLanes: 3,
    wordWrap: 'off',
    lineNumbersMinChars: 3,
    folding: false,
    glyphMargin: false,
    stickyScroll: { enabled: false },
    renderLineHighlight: readOnly ? 'none' : 'line',
    scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
    guides:
      settings.guides === false
        ? { indentation: false, bracketPairs: false }
        : { indentation: true, bracketPairs: true },
    bracketPairColorization: { enabled: settings.bracketPairColorization !== false },
  };
}

function createSpacerDom(): HTMLElement {
  const dom = document.createElement('div');
  dom.className = 'wt-diff-spacer';
  dom.setAttribute('aria-hidden', 'true');
  return dom;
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
  const baseContainerRef = useRef<HTMLDivElement | null>(null);
  const oursContainerRef = useRef<HTMLDivElement | null>(null);
  const resultContainerRef = useRef<HTMLDivElement | null>(null);
  const theirsContainerRef = useRef<HTMLDivElement | null>(null);
  const baseEditorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const oursEditorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const resultEditorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const theirsEditorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const blocksRef = useRef<ParsedConflictBlock[]>([]);
  const blocksForDiffRef = useRef<ConflictBlockLike[]>([]);
  const widgetsRef = useRef<ContentWidgetEntry[]>([]);
  const decorationIdsRef = useRef<Record<PaneSide, string[]>>({
    base: [],
    ours: [],
    result: [],
    theirs: [],
  });
  const zoneIdsRef = useRef<Record<PaneSide, string[]>>({
    base: [],
    ours: [],
    result: [],
    theirs: [],
  });
  const activeBlockRef = useRef(activeBlockIndex);
  const activeBlockSideRef = useRef<'center' | 'cursor'>('center');
  const sourceRef = useRef<ConflictChangeSource>('user');
  const onResultChangeRef = useRef(onResultChange);
  const onActiveBlockChangeRef = useRef(onActiveBlockChange);
  const onBlockAcceptedRef = useRef(onBlockAccepted);
  const onSaveRequestRef = useRef<(() => void) | null>(null);
  const staticDiffRef = useRef<ConflictDiffStatic | null>(null);
  const diffModelRef = useRef<ConflictDiffModel | null>(null);
  const expandedChunksRef = useRef<Set<string>>(new Set());
  const diffTimerRef = useRef<number | null>(null);
  const layoutRafRef = useRef<number | null>(null);
  const scrollSuspendRafRef = useRef<number | null>(null);
  const scrollSyncSuspendedRef = useRef(false);
  const expectedScrollRef = useRef(
    new Map<Monaco.editor.IStandaloneCodeEditor, { top: number; left: number }>(),
  );
  const fileRef = useRef(file);
  fileRef.current = file;
  const sideContentRef = useRef<{
    base: string;
    ours: string;
    theirs: string;
  } | null>(null);
  const [showBase, setShowBase] = useState(true);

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

  function editorForSide(side: PaneSide): Monaco.editor.IStandaloneCodeEditor | null {
    switch (side) {
      case 'base':
        return baseEditorRef.current;
      case 'ours':
        return oursEditorRef.current;
      case 'result':
        return resultEditorRef.current;
      case 'theirs':
        return theirsEditorRef.current;
    }
  }

  function modelValueForSide(side: PaneSide): string {
    return editorForSide(side)?.getModel()?.getValue() ?? '';
  }

  function resolveBlockBase(
    block: ParsedConflictBlock,
    index: number,
  ): string | undefined {
    if (block.base !== undefined) return block.base;
    const fileBlocks = fileRef.current.blocks ?? [];
    const byIndex = fileBlocks[index];
    if (
      byIndex &&
      byIndex.ours === block.ours &&
      byIndex.theirs === block.theirs
    ) {
      return byIndex.base;
    }
    return fileBlocks.find(
      (candidate) =>
        candidate.ours === block.ours && candidate.theirs === block.theirs,
    )?.base;
  }

  function buildBlocksForDiff(blocks: ParsedConflictBlock[]): ConflictBlockLike[] {
    return blocks.map((block) => ({
      index: block.index,
      startLine: block.startLine,
      endLine: block.endLine,
      ours: block.ours,
      theirs: block.theirs,
      // base из разметки diff3, если он есть в самом результате; иначе
      // модель берёт базовый слайс выровненного чанка (точнее, чем поиск по
      // повторяющемуся тексту в устаревшем списке blocks с сервера).
      ...(block.base !== undefined ? { base: block.base } : {}),
    }));
  }

  /**
   * Текст общего предка (base) для конкретного блока. Берётся из диапазона
   * base в актуальной diff-модели (если модель построена), иначе — из
   * diff3-разметки/серверного списка блоков.
   */
  function baseTextForBlock(block: ParsedConflictBlock, index: number): string | undefined {
    const diff = diffModelRef.current;
    const staticDiff = staticDiffRef.current;
    if (diff && staticDiff) {
      const range = getBlockRangeForSide(diff, block.index, 'base');
      if (range) {
        if (range.endLine <= range.startLine) return '';
        return staticDiff.baseLines
          .slice(range.startLine, range.endLine)
          .join('\n');
      }
    }
    return resolveBlockBase(block, index);
  }

  function clearWidgets(): void {
    const editor = resultEditorRef.current;
    const entries = widgetsRef.current;
    widgetsRef.current = [];
    if (!editor) {
      for (const entry of entries) entry.dom.remove();
      return;
    }
    for (const entry of entries) {
      try {
        editor.removeContentWidget(entry.widget);
      } catch {
        // editor уже мог быть освобождён
      }
      entry.dom.remove();
    }
  }

  function suspendScrollSync(): void {
    scrollSyncSuspendedRef.current = true;
    if (scrollSuspendRafRef.current !== null) {
      cancelAnimationFrame(scrollSuspendRafRef.current);
    }
    scrollSuspendRafRef.current = requestAnimationFrame(() => {
      scrollSuspendRafRef.current = null;
      scrollSyncSuspendedRef.current = false;
    });
  }

  function handleEditorScroll(source: Monaco.editor.IStandaloneCodeEditor): void {
    if (scrollSyncSuspendedRef.current) return;
    const top = source.getScrollTop();
    const left = source.getScrollLeft();
    const expected = expectedScrollRef.current.get(source);
    if (
      expected &&
      Math.abs(expected.top - top) <= 1 &&
      Math.abs(expected.left - left) <= 1
    ) {
      expectedScrollRef.current.delete(source);
      return;
    }
    expectedScrollRef.current.delete(source);
    const layout = source.getLayoutInfo();
    const maxVertical = Math.max(0, source.getScrollHeight() - layout.height);
    const maxHorizontal = Math.max(0, source.getScrollWidth() - layout.width);
    const ratioVertical = maxVertical > 0 ? top / maxVertical : 0;
    const ratioHorizontal = maxHorizontal > 0 ? left / maxHorizontal : 0;
    for (const side of PANE_SIDES) {
      const other = editorForSide(side);
      if (!other || other === source) continue;
      const otherLayout = other.getLayoutInfo();
      const otherMaxVertical = Math.max(
        0,
        other.getScrollHeight() - otherLayout.height,
      );
      const otherMaxHorizontal = Math.max(
        0,
        other.getScrollWidth() - otherLayout.width,
      );
      const targetTop = ratioVertical * otherMaxVertical;
      const targetLeft = ratioHorizontal * otherMaxHorizontal;
      if (
        Math.abs(other.getScrollTop() - targetTop) > 0.5 ||
        Math.abs(other.getScrollLeft() - targetLeft) > 0.5
      ) {
        expectedScrollRef.current.set(other, {
          top: targetTop,
          left: targetLeft,
        });
        other.setScrollTop(targetTop);
        other.setScrollLeft(targetLeft);
      }
    }
  }

  function updateDecorations(activeIndex: number): void {
    const diff = diffModelRef.current;
    const activeBlock =
      activeIndex >= 0
        ? blocksRef.current.find((block) => block.index === activeIndex) ?? null
        : null;

    for (const side of PANE_SIDES) {
      const editor = editorForSide(side);
      if (!editor) continue;
      const model = editor.getModel();
      if (!model) continue;
      const lineCount = model.getLineCount();
      const clampLine = (value: number) =>
        Math.max(1, Math.min(value, lineCount));
      const decorations: Monaco.editor.IModelDeltaDecoration[] = [];

      const pushLineDecoration = (
        lineNumberOneBased: number,
        status: 'added' | 'modified' | 'removed' | 'conflict',
      ) => {
        if (decorations.length >= MAX_DECORATIONS_PER_PANE) return;
        const line = clampLine(lineNumberOneBased);
        const position =
          status === 'added'
            ? monaco.editor.OverviewRulerLane.Left
            : status === 'removed'
              ? monaco.editor.OverviewRulerLane.Right
              : status === 'modified'
                ? monaco.editor.OverviewRulerLane.Center
                : monaco.editor.OverviewRulerLane.Full;
        decorations.push({
          range: new monaco.Range(line, 1, line, 1),
          options: {
            isWholeLine: true,
            className: LINE_CLASS[status],
            linesDecorationsClassName: `wt-diff-gutter ${GUTTER_CLASS[status]}`,
            overviewRuler: {
              color: OVERVIEW_COLOR[status],
              position,
            },
          },
        });
      };

      if (diff) {
        for (const chunk of diff.chunks) {
          if (chunk.kind === 'unchanged') continue;
          const slice = chunk[side];
          if (!slice.lines.length) continue;
          const lines: ConflictDiffLine[] = slice.lines;
          for (const line of lines) {
            if (line.status === 'unchanged') continue;
            const status =
              line.status === 'conflict'
                ? 'conflict'
                : line.status === 'added'
                  ? 'added'
                  : line.status === 'removed'
                    ? 'removed'
                    : 'modified';
            const lineNumber = line.lineNumber + 1;
            pushLineDecoration(lineNumber, status);
            if (line.words && line.words.length > 0) {
              const clampedLine = clampLine(lineNumber);
              const maxColumn = model.getLineMaxColumn(clampedLine);
              for (const segment of line.words) {
                if (
                  decorations.length >= MAX_DECORATIONS_PER_PANE ||
                  segment.end <= segment.start
                ) {
                  continue;
                }
                const startColumn = Math.max(
                  1,
                  Math.min(segment.start + 1, maxColumn),
                );
                const endColumn = Math.max(
                  startColumn,
                  Math.min(segment.end + 1, maxColumn),
                );
                if (endColumn <= startColumn) continue;
                decorations.push({
                  range: new monaco.Range(
                    clampedLine,
                    startColumn,
                    clampedLine,
                    endColumn,
                  ),
                  options: {
                    inlineClassName: WORD_CLASS[segment.kind] ?? 'wt-word-changed',
                  },
                });
              }
            }
          }
        }
      }

      if (activeBlock) {
        let range: ConflictLineRange | null = null;
        if (side === 'result') {
          range = {
            startLine: Math.max(0, activeBlock.startLine - 1),
            endLine: Math.max(activeBlock.startLine, activeBlock.endLine),
          };
        } else if (diff) {
          const sideRange = getBlockRangeForSide(diff, activeIndex, side);
          if (sideRange && sideRange.endLine > sideRange.startLine) {
            range = sideRange;
          }
        }
        if (range) {
          const startLine = clampLine(range.startLine + 1);
          const endLine = clampLine(Math.max(range.endLine, range.startLine + 1));
          decorations.push({
            range: new monaco.Range(startLine, 1, endLine, 1),
            options: {
              isWholeLine: true,
              className:
                side === 'result'
                  ? 'wt-conflict-active-line'
                  : 'wt-conflict-active-side-line',
              linesDecorationsClassName:
                'wt-diff-gutter wt-diff-gutter-active',
              overviewRuler: {
                color: '#f59e0b',
                position: monaco.editor.OverviewRulerLane.Full,
              },
              zIndex: 5,
            },
          });
        }
      }

      decorationIdsRef.current[side] = editor.deltaDecorations(
        decorationIdsRef.current[side],
        decorations,
      );
    }
  }

  function renderWidgets(): void {
    clearWidgets();
    const editor = resultEditorRef.current;
    if (!editor) return;
    for (const block of blocksRef.current) {
      const dom = document.createElement('div');
      dom.className = 'wt-conflict-widget';
      dom.dataset.conflictBlockIndex = String(block.index);
      dom.dataset.conflictBlockStartLine = String(block.startLine);
      const makeButton = (
        label: string,
        action: string,
        side: ConflictBlockAcceptSide,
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
        dom.appendChild(button);
      };
      makeButton(
        'Принять слева',
        'accept-left',
        'ours',
        'Заменить конфликтный блок вариантом текущей ветки',
      );
      makeButton(
        'Принять справа',
        'accept-right',
        'theirs',
        'Заменить конфликтный блок вариантом вливаемой ветки',
      );
      const baseText = baseTextForBlock(block, block.index);
      const hasBase = typeof baseText === 'string' && baseText.length > 0;
      makeButton(
        hasBase ? 'Принять base' : 'Отклонить',
        'accept-base',
        'base',
        hasBase
          ? 'Заменить конфликтный блок общим предком (base)'
          : 'Отклонить обе стороны и удалить блок',
      );
      makeButton(
        'Принять оба',
        'accept-both',
        'both',
        'Объединить варианты текущей и вливаемой ветки',
      );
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
      editor.addContentWidget(widget);
      widgetsRef.current.push({ widget, dom });
    }
  }

  function createCollapsedDom(chunkId: string, hiddenCount: number): HTMLElement {
    const dom = document.createElement('div');
    dom.className = 'wt-collapsed-zone';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'wt-collapsed-button';
    button.dataset.conflictCollapseChunk = chunkId;
    button.dataset.conflictCollapsedLines = String(hiddenCount);
    button.textContent = `⋯ ${hiddenCount} неизменённых строк`;
    button.title = 'Показать неизменённые строки';
    button.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      expandedChunksRef.current.add(chunkId);
      scheduleLayoutApply();
    });
    dom.appendChild(button);
    return dom;
  }

  function applyEditorLayout(
    side: PaneSide,
    editor: Monaco.editor.IStandaloneCodeEditor,
  ): void {
    const diff = diffModelRef.current;
    const model = editor.getModel();
    if (!diff || !model) return;
    const lineCount = model.getLineCount();
    const clampAfterLine = (value: number) =>
      Math.max(0, Math.min(value, lineCount));
    const hiddenRanges: Monaco.IRange[] = [];
    const zoneSpecs: Array<{
      afterLineNumber: number;
      heightInLines: number;
      domNode: HTMLElement;
      suppressMouseDown: boolean;
    }> = [];

    const isCollapsedUnchanged = (chunk: ConflictDiffChunk): boolean => {
      if (chunk.kind !== 'unchanged') return false;
      if (expandedChunksRef.current.has(chunk.id)) return false;
      const slice = chunk[side];
      const length = slice.endLine - slice.startLine;
      return length > UNCHANGED_CONTEXT_LINES * 2 + 1;
    };

    for (const chunk of diff.chunks) {
      const slice = chunk[side];
      const length = slice.endLine - slice.startLine;
      if (chunk.kind === 'unchanged') {
        if (isCollapsedUnchanged(chunk)) {
          const hiddenStart = slice.startLine + UNCHANGED_CONTEXT_LINES;
          const hiddenEnd = slice.endLine - UNCHANGED_CONTEXT_LINES;
          const hiddenCount = hiddenEnd - hiddenStart;
          if (hiddenCount > 0) {
            hiddenRanges.push(
              new monaco.Range(hiddenStart + 1, 1, hiddenEnd, 1),
            );
            zoneSpecs.push({
              afterLineNumber: clampAfterLine(hiddenStart),
              heightInLines: 1,
              domNode: createCollapsedDom(chunk.id, hiddenCount),
              suppressMouseDown: false,
            });
          }
        }
        continue;
      }
      const targetHeight = Math.max(
        ...DIFF_SIDES.map(
          (diffSide) => chunk[diffSide].endLine - chunk[diffSide].startLine,
        ),
      );
      const spacer = targetHeight - length;
      if (spacer > 0) {
        const afterLine = length > 0 ? slice.endLine : slice.startLine;
        zoneSpecs.push({
          afterLineNumber: clampAfterLine(afterLine),
          heightInLines: spacer,
          domNode: createSpacerDom(),
          suppressMouseDown: true,
        });
      }
    }

    zoneSpecs.sort((a, b) => a.afterLineNumber - b.afterLineNumber);
    const editorWithHiddenAreas = editor as Monaco.editor.IStandaloneCodeEditor & {
      setHiddenAreas?: (ranges: Monaco.IRange[], source?: string) => void;
    };
    if (typeof editorWithHiddenAreas.setHiddenAreas === 'function') {
      editorWithHiddenAreas.setHiddenAreas(hiddenRanges);
    }
    const previousZoneIds = zoneIdsRef.current[side];
    const nextZoneIds: string[] = [];
    editor.changeViewZones((accessor) => {
      for (const zoneId of previousZoneIds) {
        try {
          accessor.removeZone(zoneId);
        } catch {
          // зона могла быть уже удалена
        }
      }
      for (const spec of zoneSpecs) {
        const zone = {
          afterLineNumber: spec.afterLineNumber,
          heightInLines: spec.heightInLines,
          domNode: spec.domNode,
          suppressMouseDown: spec.suppressMouseDown,
        } as Monaco.editor.IViewZone;
        nextZoneIds.push(accessor.addZone(zone));
      }
    });
    zoneIdsRef.current[side] = nextZoneIds;
  }

  function applyLayout(): void {
    const diff = diffModelRef.current;
    if (!diff) return;
    suspendScrollSync();
    const saved: Array<{
      editor: Monaco.editor.IStandaloneCodeEditor;
      top: number;
      left: number;
    }> = [];
    for (const side of PANE_SIDES) {
      const editor = editorForSide(side);
      if (!editor || !editor.getModel()) continue;
      saved.push({
        editor,
        top: editor.getScrollTop(),
        left: editor.getScrollLeft(),
      });
    }
    for (const side of PANE_SIDES) {
      const editor = editorForSide(side);
      if (!editor || !editor.getModel()) continue;
      applyEditorLayout(side, editor);
    }
    for (const entry of saved) {
      entry.editor.setScrollTop(entry.top);
      entry.editor.setScrollLeft(entry.left);
    }
  }

  function scheduleLayoutApply(): void {
    if (layoutRafRef.current !== null) return;
    layoutRafRef.current = requestAnimationFrame(() => {
      layoutRafRef.current = null;
      applyLayout();
    });
  }

  function recomputeDiff(options?: { deferLayout?: boolean }): void {
    const staticDiff = staticDiffRef.current;
    const model = resultEditorRef.current?.getModel();
    if (!staticDiff || !model) return;
    const resultText = model.getValue();
    if (blocksForDiffRef.current.length === 0) {
      const live = parseConflictBlocks(resultText);
      blocksForDiffRef.current = buildBlocksForDiff(live);
    }
    const next = buildConflictDiffModel(
      staticDiff,
      resultText,
      blocksForDiffRef.current,
    );
    diffModelRef.current = next;
    updateDecorations(activeBlockRef.current);
    if (options?.deferLayout) {
      scheduleLayoutApply();
    } else {
      applyLayout();
    }
  }

  function scheduleDiffRecompute(): void {
    if (diffTimerRef.current !== null) {
      window.clearTimeout(diffTimerRef.current);
    }
    diffTimerRef.current = window.setTimeout(() => {
      diffTimerRef.current = null;
      recomputeDiff({ deferLayout: true });
    }, DIFF_DEBOUNCE_MS);
  }

  function clearDiffTimer(): void {
    if (diffTimerRef.current !== null) {
      window.clearTimeout(diffTimerRef.current);
      diffTimerRef.current = null;
    }
  }

  function revealActiveBlock(index: number): void {
    const blocks = blocksRef.current;
    const active = blocks.find((block) => block.index === index);
    if (!active) return;
    const diff = diffModelRef.current;
    suspendScrollSync();
    const reveal = (
      editor: Monaco.editor.IStandaloneCodeEditor | null,
      line: number,
    ) => {
      if (!editor) return;
      const model = editor.getModel();
      if (!model) return;
      const clamped = Math.max(1, Math.min(line, model.getLineCount()));
      editor.revealLineInCenterIfOutsideViewport(clamped);
    };
    const resultEditor = resultEditorRef.current;
    if (resultEditor && activeBlockSideRef.current === 'center') {
      reveal(resultEditor, active.startLine);
    }
    if (diff) {
      for (const side of ['ours', 'theirs', 'base'] as const) {
        const editor = editorForSide(side);
        if (!editor) continue;
        const range = getBlockRangeForSide(diff, active.index, side);
        const line = range ? range.startLine + 1 : active.startLine;
        reveal(editor, line);
      }
    }
  }

  function handleModelChange(source: ConflictChangeSource): void {
    const editor = resultEditorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) return;
    const value = model.getValue();
    const blocks = parseConflictBlocks(value);
    blocksRef.current = blocks;
    blocksForDiffRef.current = buildBlocksForDiff(blocks);
    if (blocks.length === 0) {
      if (activeBlockRef.current !== -1) {
        activeBlockRef.current = -1;
        onActiveBlockChangeRef.current(-1);
      }
    } else if (!blocks.some((block) => block.index === activeBlockRef.current)) {
      const previous = activeBlockRef.current;
      const next =
        previous < 0
          ? 0
          : Math.min(previous, blocks.length - 1);
      activeBlockRef.current = next;
      onActiveBlockChangeRef.current(next);
    }
    if (source === 'accept-block' || source === 'replace' || source === 'sync') {
      clearDiffTimer();
      recomputeDiff({ deferLayout: true });
    } else {
      updateDecorations(activeBlockRef.current);
      scheduleDiffRecompute();
    }
    renderWidgets();
    onResultChangeRef.current(value, blocks, source);
  }

  function applyBlockById(index: number, side: ConflictBlockAcceptSide): void {
    const editor = resultEditorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) return;
    const blocks = parseConflictBlocks(model.getValue());
    blocksRef.current = blocks;
    const block = blocks.find((item) => item.index === index) ?? blocks[index];
    if (!block) return;
    let replacement = '';
    if (side === 'ours') {
      replacement = block.ours;
    } else if (side === 'theirs') {
      replacement = block.theirs;
    } else if (side === 'both') {
      replacement = combineConflictSides(block.ours, block.theirs);
    } else {
      replacement = baseTextForBlock(block, block.index) ?? '';
    }
    if (
      replacement &&
      block.raw.endsWith('\n') &&
      !replacement.endsWith('\n')
    ) {
      replacement += '\n';
    }
    onBlockAcceptedRef.current?.(blockSignature(block), replacement);
    const range = new monaco.Range(
      model.getPositionAt(block.start).lineNumber,
      model.getPositionAt(block.start).column,
      model.getPositionAt(block.end).lineNumber,
      model.getPositionAt(block.end).column,
    );
    sourceRef.current = 'accept-block';
    editor.pushUndoStop();
    editor.executeEdits('conflict-accept-block', [
      { range, text: replacement, forceMoveMarkers: true },
    ]);
    editor.pushUndoStop();
    sourceRef.current = 'user';
    editor.focus();
  }

  function replaceResultValue(text: string): void {
    const editor = resultEditorRef.current;
    const model = editor?.getModel();
    if (!editor || !model) return;
    if (model.getValue() === text) {
      handleModelChange('replace');
      return;
    }
    sourceRef.current = 'replace';
    editor.pushUndoStop();
    editor.executeEdits('conflict-replace-result', [
      {
        range: model.getFullModelRange(),
        text,
        forceMoveMarkers: true,
      },
    ]);
    editor.pushUndoStop();
    sourceRef.current = 'user';
  }

  useImperativeHandle(
    ref,
    () => ({
      acceptBlock: (index, side) => applyBlockById(index, side),
      replaceResult: (text) => replaceResultValue(text),
      getResultValue: () =>
        resultEditorRef.current?.getModel()?.getValue() ?? file.result ?? '',
      getBlocks: () =>
        parseConflictBlocks(
          resultEditorRef.current?.getModel()?.getValue() ?? '',
        ),
      revealBlock: (index) => {
        const blocks = parseConflictBlocks(
          resultEditorRef.current?.getModel()?.getValue() ?? '',
        );
        blocksRef.current = blocks;
        blocksForDiffRef.current = buildBlocksForDiff(blocks);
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

  // Создание моделей/редакторов Monaco для файла (один раз на файл).
  useEffect(() => {
    const baseContainer = baseContainerRef.current;
    const oursContainer = oursContainerRef.current;
    const resultContainer = resultContainerRef.current;
    const theirsContainer = theirsContainerRef.current;
    if (!baseContainer || !oursContainer || !resultContainer || !theirsContainer) {
      return;
    }
    const currentSettings = useEditorStore.getState().settings;
    applyEditorTheme(currentSettings.theme);
    const languageId = languageIdFromPath(file.path);
    const nonce = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const uriBase = `inmemory://worktree-conflict/${conflictId}/${encodeURIComponent(file.path)}/${nonce}`;

    const baseText = file.base ?? '';
    const oursText = file.ours ?? '';
    const theirsText = file.theirs ?? '';
    const resultText = file.result ?? '';
    sideContentRef.current = {
      base: baseText,
      ours: oursText,
      theirs: theirsText,
    };
    staticDiffRef.current = prepareConflictDiff({
      base: baseText,
      ours: oursText,
      theirs: theirsText,
    });
    expandedChunksRef.current = new Set();
    decorationIdsRef.current = { base: [], ours: [], result: [], theirs: [] };
    zoneIdsRef.current = { base: [], ours: [], result: [], theirs: [] };
    expectedScrollRef.current.clear();

    const baseModel = monaco.editor.createModel(
      baseText,
      languageId,
      monaco.Uri.parse(`${uriBase}/base`),
    );
    const oursModel = monaco.editor.createModel(
      oursText,
      languageId,
      monaco.Uri.parse(`${uriBase}/ours`),
    );
    const resultModel = monaco.editor.createModel(
      resultText,
      languageId,
      monaco.Uri.parse(`${uriBase}/result`),
    );
    const theirsModel = monaco.editor.createModel(
      theirsText,
      languageId,
      monaco.Uri.parse(`${uriBase}/theirs`),
    );
    const baseEditor = monaco.editor.create(baseContainer, {
      ...editorOptions(currentSettings, true, 'Общий предок (base)'),
      model: baseModel,
    });
    const oursEditor = monaco.editor.create(oursContainer, {
      ...editorOptions(currentSettings, true, `Текущая ветка (${baseBranch})`),
      model: oursModel,
    });
    const resultEditor = monaco.editor.create(resultContainer, {
      ...editorOptions(currentSettings, false, 'Результат'),
      model: resultModel,
    });
    const theirsEditor = monaco.editor.create(theirsContainer, {
      ...editorOptions(currentSettings, true, `Вливается (${branch})`),
      model: theirsModel,
    });
    baseEditorRef.current = baseEditor;
    oursEditorRef.current = oursEditor;
    resultEditorRef.current = resultEditor;
    theirsEditorRef.current = theirsEditor;
    blocksRef.current = parseConflictBlocks(resultText);
    blocksForDiffRef.current = buildBlocksForDiff(blocksRef.current);
    activeBlockRef.current = blocksRef.current.length > 0 ? 0 : -1;
    activeBlockSideRef.current = 'center';

    const changeSubscription = resultModel.onDidChangeContent(() => {
      const source = sourceRef.current;
      sourceRef.current = 'user';
      handleModelChange(source);
    });
    const cursorSubscription = resultEditor.onDidChangeCursorPosition((event) => {
      const blocks = blocksRef.current;
      if (blocks.length === 0) return;
      const line = event.position.lineNumber;
      const containing = blocks.find(
        (block) => line >= block.startLine && line <= block.endLine,
      );
      const next = containing ? containing.index : -1;
      if (next !== activeBlockRef.current) {
        activeBlockRef.current = next;
        activeBlockSideRef.current = 'cursor';
        onActiveBlockChangeRef.current(next);
        updateDecorations(next);
        activeBlockSideRef.current = 'center';
      }
    });
    const saveCommand = () => {
      onSaveRequestRef.current?.();
    };
    for (const editor of [baseEditor, oursEditor, resultEditor, theirsEditor]) {
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, saveCommand);
    }
    const scrollSubscriptions = [baseEditor, oursEditor, resultEditor, theirsEditor].map(
      (editor) => editor.onDidScrollChange(() => handleEditorScroll(editor)),
    );

    // Модель строится раньше виджетов: подписи «Принять base»/«Отклонить»
    // используют базовый диапазон актуального diff.
    recomputeDiff({ deferLayout: false });
    renderWidgets();
    if (activeBlockRef.current >= 0) {
      revealActiveBlock(activeBlockRef.current);
    }

    return () => {
      clearDiffTimer();
      if (layoutRafRef.current !== null) {
        cancelAnimationFrame(layoutRafRef.current);
        layoutRafRef.current = null;
      }
      if (scrollSuspendRafRef.current !== null) {
        cancelAnimationFrame(scrollSuspendRafRef.current);
        scrollSuspendRafRef.current = null;
      }
      scrollSyncSuspendedRef.current = false;
      expectedScrollRef.current.clear();
      changeSubscription.dispose();
      cursorSubscription.dispose();
      for (const subscription of scrollSubscriptions) subscription.dispose();
      clearWidgets();
      baseEditor.dispose();
      oursEditor.dispose();
      resultEditor.dispose();
      theirsEditor.dispose();
      baseModel.dispose();
      oursModel.dispose();
      resultModel.dispose();
      theirsModel.dispose();
      baseEditorRef.current = null;
      oursEditorRef.current = null;
      resultEditorRef.current = null;
      theirsEditorRef.current = null;
      decorationIdsRef.current = { base: [], ours: [], result: [], theirs: [] };
      zoneIdsRef.current = { base: [], ours: [], result: [], theirs: [] };
      blocksRef.current = [];
      blocksForDiffRef.current = [];
      staticDiffRef.current = null;
      diffModelRef.current = null;
      sideContentRef.current = null;
      expandedChunksRef.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conflictId, file.path]);

  // Активный конфликтный блок: подсветка по реальным диапазонам и скролл всех панелей.
  useEffect(() => {
    activeBlockRef.current = activeBlockIndex;
    updateDecorations(activeBlockIndex);
    if (activeBlockIndex >= 0) {
      revealActiveBlock(activeBlockIndex);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBlockIndex]);

  // Обновление настроек редактора (тема, шрифт, размер, guides) без пересоздания моделей.
  useEffect(() => {
    applyEditorTheme(settings.theme);
    const roOptions = editorOptions(settings, true);
    const editOptions = editorOptions(settings, false, 'Результат');
    if (baseEditorRef.current) {
      baseEditorRef.current.updateOptions({
        ...roOptions,
        ariaLabel: 'Общий предок (base)',
      });
    }
    if (oursEditorRef.current) {
      oursEditorRef.current.updateOptions({
        ...roOptions,
        ariaLabel: `Текущая ветка (${baseBranch})`,
      });
    }
    if (resultEditorRef.current) {
      resultEditorRef.current.updateOptions(editOptions);
    }
    if (theirsEditorRef.current) {
      theirsEditorRef.current.updateOptions({
        ...roOptions,
        ariaLabel: `Вливается (${branch})`,
      });
    }
    scheduleLayoutApply();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings, baseBranch, branch]);

  // Переключение видимости панели base не пересоздаёт редакторы и модели.
  useEffect(() => {
    if (!showBase) return;
    const baseEditor = baseEditorRef.current;
    if (!baseEditor) return;
    const raf = requestAnimationFrame(() => {
      baseEditor.layout();
    });
    return () => cancelAnimationFrame(raf);
  }, [showBase]);

  // Синхронизация результата, пришедшего извне (сохранение/перезагрузка файла).
  useEffect(() => {
    const editor = resultEditorRef.current;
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

  // Если сервер перечитал base/ours/theirs (например, после обновления деталей) —
  // обновляем read-only модели и статический diff, не трогая result и undo-историю.
  useEffect(() => {
    const current = {
      base: file.base ?? '',
      ours: file.ours ?? '',
      theirs: file.theirs ?? '',
    };
    const previous = sideContentRef.current;
    if (!previous) {
      sideContentRef.current = current;
      return;
    }
    if (
      previous.base === current.base &&
      previous.ours === current.ours &&
      previous.theirs === current.theirs
    ) {
      return;
    }
    sideContentRef.current = current;
    staticDiffRef.current = prepareConflictDiff(current);
    const syncModel = (
      editor: Monaco.editor.IStandaloneCodeEditor | null,
      value: string,
    ) => {
      const model = editor?.getModel();
      if (!model || model.getValue() === value) return;
      model.setValue(value);
    };
    syncModel(baseEditorRef.current, current.base);
    syncModel(oursEditorRef.current, current.ours);
    syncModel(theirsEditorRef.current, current.theirs);
    recomputeDiff({ deferLayout: true });
  }, [file.base, file.ours, file.theirs]);

  const columnHeaderClass =
    'flex shrink-0 items-center gap-1.5 border-b border-slate-700/70 bg-[#25272b] px-2 py-1 text-[11px] font-semibold text-slate-300';

  return (
    <div data-worktree-conflict-panes="true" className="flex min-h-0 flex-1 flex-col">
      <style>{CONFLICT_STYLES}</style>
      <div
        data-conflict-panes-toolbar="true"
        className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-700/70 bg-[#1f2124] px-2 py-1 text-[11px] text-slate-400"
      >
        <button
          type="button"
          data-conflict-toggle-base={showBase ? 'true' : 'false'}
          onClick={() => setShowBase((value) => !value)}
          className="rounded border border-slate-700 px-1.5 py-0.5 text-[11px] text-slate-300 hover:bg-white/5 disabled:opacity-40"
          title="Показать или скрыть панель общего предка (base)"
        >
          {showBase ? 'Скрыть общий предок (base)' : 'Показать общий предок (base)'}
        </button>
        <span data-conflict-unchanged-context="true">
          Неизменённые участки схлопнуты · контекст {UNCHANGED_CONTEXT_LINES} строк
        </span>
        {file.truncated && (
          <span
            data-conflict-truncated="true"
            className="rounded border border-amber-500/40 bg-amber-950/40 px-1.5 py-0.5 text-amber-200"
          >
            Файл показан не полностью (превышен лимит размера) — diff по доступной части
          </span>
        )}
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col border-r border-slate-700/70">
          <div className={columnHeaderClass}>
            <span className="truncate" title={`Текущая ветка (${baseBranch})`}>
              Текущая ветка ({baseBranch})
            </span>
          </div>
          <div
            ref={oursContainerRef}
            className="min-h-0 flex-1"
            data-conflict-pane="ours"
          />
        </div>
        <div
          className="flex min-h-0 min-w-0 flex-[0.9] flex-col border-r border-slate-700/70"
          style={showBase ? undefined : ({ display: 'none' } as CSSProperties)}
        >
          <div className={columnHeaderClass}>
            <span className="truncate" title="Общий предок (base)">
              Общий предок (base)
            </span>
          </div>
          <div
            ref={baseContainerRef}
            className="min-h-0 flex-1"
            data-conflict-pane="base"
          />
        </div>
        <div className="flex min-h-0 min-w-0 flex-[1.15] flex-col border-r border-slate-700/70">
          <div className="flex shrink-0 items-center gap-1.5 border-b border-slate-700/70 bg-[#25272b] px-2 py-1 text-[11px] font-semibold text-slate-200">
            <span>Результат</span>
          </div>
          <div
            ref={resultContainerRef}
            className="min-h-0 flex-1"
            data-conflict-pane="result"
          />
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className={columnHeaderClass}>
            <span className="truncate" title={`Вливается (${branch})`}>
              Вливается ({branch})
            </span>
          </div>
          <div
            ref={theirsContainerRef}
            className="min-h-0 flex-1"
            data-conflict-pane="theirs"
          />
        </div>
      </div>
    </div>
  );
});
