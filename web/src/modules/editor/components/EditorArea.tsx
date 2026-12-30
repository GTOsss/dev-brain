import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  AlertTriangle,
  Check,
  Code2,
  Columns2,
  Copy,
  Eye,
  FileText,
  FolderOpen,
  Globe2,
  Info,
  ListTree,
  Loader2,
  PanelBottom,
  RefreshCw,
  Save,
  Settings,
  X,
} from 'lucide-react';
import { monaco, applyEditorTheme } from '../monaco/setup';
import type * as Monaco from 'monaco-editor';
import { editorModelService } from '../monaco/modelService';
import { editorViewStates } from '../monaco/viewStates';
import {
  installWebStormMultiCursor,
  type MultiCursorState,
} from '../monaco/webstormMultiCursor';
import { documentService, onEditorReload } from '../documents/documentService';
import { useEditorStore, type EditorConflict } from '../store';
import { useProblemsStore, diagnosticToProblem, type ProblemItem } from '../problems/store';
import { useLanguageRegistryStore } from '../languages/languageRegistryStore';
import { useLanguageSettingsDialogStore } from '../languages/languageSettingsStore';
import { OutlinePanel, symbolKindLabel, type OutlineSymbol } from './OutlinePanel';
import { ProblemsPanel } from './ProblemsPanel';
import { MarkdownPreview } from './MarkdownPreview';
import { QuickOpen, type QuickOpenItem } from './QuickOpen';
import { useProjectsStore } from '@/modules/projects/store';
import { useFileTreeStore } from '@/modules/projects/fileTreeStore';
import { joinProjectPath } from '@/modules/projects/utils';
import { FileTypeIcon } from '@/modules/projects/components/FileTypeIcon';
import { formatFileSize } from '@/modules/projects/utils';
import { api } from '@/shared/api/client';
import type { ProjectGitHeadContent } from '@/shared/types';
import { getActiveLspClient, setEditorRevealHandler } from '../lsp/context';
import { applyWorkspaceEditClient, executeLspCodeAction, openLspUri, uriToRelative } from '../lsp/applyEdit';
import { fireInlayHintsChanged, fireSemanticTokensChanged } from '../lsp/providers';
import { computeGitChangeBlocks, type GitChangeBlock } from '../git/gitChanges';
import { buildGitDecorations } from '../git/gitDecorations';
import {
  closeActiveEditorTab,
  rebuildProject,
  setExplicitSavePrepareHook,
  switchEditorTab,
} from '../commands';

type QuickMode = 'files' | 'symbols' | 'outline' | 'hierarchy';

interface QuickState {
  mode: QuickMode;
  title: string;
  placeholder: string;
  items: QuickOpenItem[];
  loading: boolean;
  filterLocally: boolean;
  emptyText?: string;
}

interface PendingReveal {
  uri: string;
  range?: { start: { line: number; character: number }; end: { line: number; character: number } };
  selectionOrPosition?: any;
}

const PROSE_LANGUAGE_IDS = new Set(['markdown', 'plaintext']);

const MARKDOWN_PREVIEW_MODES = [
  { mode: 'editor', label: 'Только исходник', icon: Code2 },
  { mode: 'split', label: 'Исходник и превью', icon: Columns2 },
  { mode: 'preview', label: 'Только превью', icon: Eye },
] as const;

function isMarkdownFile(name: string | undefined, languageId: string | undefined): boolean {
  if (languageId === 'markdown') return true;
  return Boolean(name && /\.(md|markdown)$/i.test(name));
}

/** Для превью файлов задач `.task-manager/` скрываем YAML frontmatter (он виден в исходнике). */
function stripTaskFrontmatter(content: string): string {
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines[0]?.trim() !== '---') return content;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].trim() === '---') {
      return lines.slice(index + 1).join('\n');
    }
  }
  return content;
}

function unicodeHighlightOptionsForLanguage(languageId: string | undefined) {
  const isProse = Boolean(languageId && PROSE_LANGUAGE_IDS.has(languageId));
  return {
    ambiguousCharacters: !isProse,
    invisibleCharacters: true,
    nonBasicASCII: false,
    includeComments: false,
    includeStrings: false,
  };
}

function toLspPosition(position: Monaco.Position) {
  return { line: position.lineNumber - 1, character: position.column - 1 };
}

function fromLspRange(range: any): Monaco.IRange {
  return new monaco.Range(
    range.start.line + 1,
    range.start.character + 1,
    range.end.line + 1,
    range.end.character + 1,
  );
}

function rangeFromProblem(item: ProblemItem) {
  return {
    start: { line: item.line, character: item.character },
    end: { line: item.endLine, character: item.endCharacter },
  };
}

function flattenOutlineItems(symbols: OutlineSymbol[], depth = 0): Array<{ symbol: OutlineSymbol; depth: number }> {
  const result: Array<{ symbol: OutlineSymbol; depth: number }> = [];
  for (const symbol of symbols) {
    result.push({ symbol, depth });
    if (symbol.children?.length) result.push(...flattenOutlineItems(symbol.children, depth + 1));
  }
  return result;
}

export function EditorArea({ hideTabs = false }: { hideTabs?: boolean } = {}) {
  const projectId = useProjectsStore((state) => state.activeProjectId);
  const projectPath = useProjectsStore(
    (state) => state.projects.find((project) => project.id === state.activeProjectId)?.path ?? null,
  );
  const openedFilePath = useFileTreeStore((state) => state.openedFilePath);
  const editorState = useEditorStore();
  const {
    tabs,
    activeUri,
    dirty,
    conflicts,
    settings,
    errors,
    cursor,
    statusMessage,
    outlineOpen,
  } = editorState;
  const snapshot = useLanguageRegistryStore((state) => state.snapshot);
  const lspState = useLanguageRegistryStore((state) => state.lspState);
  const providerStatuses = useLanguageRegistryStore((state) => state.providerStatuses);
  const problemsPanelOpen = useProblemsStore((state) => state.panelOpen);
  const setProblemsPanelOpen = useProblemsStore((state) => state.setPanelOpen);
  const toggleProblemsPanel = useProblemsStore((state) => state.togglePanel);
  const toggleFilter = useProblemsStore((state) => state.toggleFilter);
  const filters = useProblemsStore((state) => state.filters);
  const byUri = useProblemsStore((state) => state.byUri);
  const setDialogOpen = useLanguageSettingsDialogStore((state) => state.setOpen);
  const focusRequest = useEditorStore((state) => state.focusRequest);

  const activeTab = tabs.find((tab) => tab.uri === activeUri) ?? null;
  const activeRelativePath = activeTab?.relativePath ?? null;
  const activeGitStatus = useFileTreeStore((state) => {
    if (!activeRelativePath) return null;
    return state.gitEntries.find((entry) => entry.path === activeRelativePath)?.status ?? null;
  });
  const activeMeta = activeUri ? editorModelService.getMeta(activeUri) : undefined;
  const activeEditorModel = activeUri ? editorModelService.getModel(activeUri) : null;
  const activeLanguageId = activeEditorModel?.getLanguageId() ?? activeMeta?.languageId ?? 'plaintext';
  const activeWordWrap = Boolean(settings.wordWrapByLanguage[activeLanguageId]);
  const languageDto = snapshot?.languages.find((language) => language.id === activeLanguageId);
  const activeLanguageCapabilities: Record<string, boolean> = languageDto?.capabilities ?? {};
  const activeIsMarkdown = Boolean(
    activeTab && !activeMeta?.binary && isMarkdownFile(activeTab.name, activeLanguageId),
  );
  const markdownMode = settings.markdownPreviewMode;
  const markdownPreviewActive = activeIsMarkdown && markdownMode !== 'editor';
  const markdownEditorVisible = !(activeIsMarkdown && markdownMode === 'preview');
  const markdownSplitVisible = activeIsMarkdown && markdownMode === 'split';

  const containerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const pendingRevealRef = useRef<PendingReveal | null>(null);
  const pendingFocusRef = useRef<string | null>(null);
  const savedReloadStateRef = useRef<{
    position: Monaco.Position | null;
    selection: Monaco.Selection | null;
    scrollTop: number;
  } | null>(null);
  const actionsRef = useRef<Record<string, () => void | Promise<void>>>({});
  const quickSeqRef = useRef(0);
  const fileIndexRef = useRef<{ projectId: string; items: QuickOpenItem[] } | null>(null);

  const [outlineSymbols, setOutlineSymbols] = useState<OutlineSymbol[]>([]);
  const [outlineLoading, setOutlineLoading] = useState(false);
  const [symbolsRevision, setSymbolsRevision] = useState(0);
  const [quick, setQuick] = useState<QuickState | null>(null);
  const [copied, setCopied] = useState(false);
  const [multiCursor, setMultiCursor] = useState<MultiCursorState>({ active: false, count: 1 });

  const handleMultiCursorState = useCallback((next: MultiCursorState) => {
    setMultiCursor((previous) =>
      previous.active === next.active && previous.count === next.count ? previous : next,
    );
  }, []);

  /* ------------------------------- Markdown-превью ------------------------------- */

  const [markdownContent, setMarkdownContent] = useState('');
  const [splitPercent, setSplitPercent] = useState(50);
  const splitRowRef = useRef<HTMLDivElement | null>(null);

  // Живое обновление превью из модели Monaco (с коротким дебаунсом при наборе).
  useEffect(() => {
    if (!activeUri || !activeIsMarkdown) {
      setMarkdownContent('');
      return;
    }
    let cancelled = false;
    let timer: number | null = null;
    const isTaskFile = Boolean(activeRelativePath?.startsWith('.task-manager/'));
    const formatPreview = (raw: string) => (isTaskFile ? stripTaskFrontmatter(raw) : raw);
    const applyContent = (next: string) => {
      if (cancelled) return;
      setMarkdownContent((previous) => (previous === next ? previous : next));
    };
    const sync = () => {
      const model = editorModelService.getModel(activeUri);
      applyContent(model ? formatPreview(model.getValue()) : '');
    };
    sync();
    const off = editorModelService.onDidChangeContent((event) => {
      if (event.uri !== activeUri) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        applyContent(formatPreview(event.model.getValue()));
      }, 120);
    });
    return () => {
      cancelled = true;
      off();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [activeUri, activeRelativePath, activeIsMarkdown]);

  // Пересчитываем раскладку Monaco после смены режима превью или ширины панелей.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      editorRef.current?.layout();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [markdownMode, splitPercent, activeUri]);

  const startSplitDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const container = splitRowRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0) return;
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const onMove = (moveEvent: PointerEvent) => {
      const percent = ((moveEvent.clientX - rect.left) / rect.width) * 100;
      setSplitPercent(Math.min(80, Math.max(20, percent)));
    };
    const onEnd = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onEnd);
      handle.removeEventListener('pointercancel', onEnd);
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onEnd);
    handle.addEventListener('pointercancel', onEnd);
  };

  /* ------------------------------ git-изменения в файле ------------------------------ */

  const [gitChanges, setGitChanges] = useState<GitChangeBlock[]>([]);
  const gitChangesRef = useRef<GitChangeBlock[]>([]);
  const gitHeadRef = useRef<{ uri: string; content: string | null } | null>(null);
  const gitDecorationIdsRef = useRef(new Map<string, string[]>());
  const [gitHeadRevision, setGitHeadRevision] = useState(0);

  const recomputeGitChanges = useCallback((uri: string, headContent: string | null) => {
    if (headContent === null) {
      gitChangesRef.current = [];
      setGitChanges([]);
      return;
    }
    const model = editorModelService.getModel(uri);
    if (!model) {
      gitChangesRef.current = [];
      setGitChanges([]);
      return;
    }
    try {
      const blocks = computeGitChangeBlocks(headContent, model.getValue());
      gitChangesRef.current = blocks;
      setGitChanges(blocks);
    } catch {
      gitChangesRef.current = [];
      setGitChanges([]);
    }
  }, []);

  const navigateGitChange = useCallback((direction: 'next' | 'prev') => {
    const editor = editorRef.current;
    if (!editor) return;
    const blocks = gitChangesRef.current;
    if (blocks.length === 0) return;
    const currentLine = editor.getPosition()?.lineNumber ?? 1;
    let target: GitChangeBlock | undefined;
    if (direction === 'next') {
      target = blocks.find((block) => block.startLine > currentLine) ?? blocks[0];
    } else {
      target =
        [...blocks].reverse().find((block) => block.startLine < currentLine) ??
        blocks[blocks.length - 1];
    }
    if (!target) return;
    const position = new monaco.Position(target.startLine, 1);
    editor.setPosition(position);
    editor.revealPositionInCenterIfOutsideViewport(position);
    editor.focus();
  }, []);

  const toggleWordWrap = useCallback(() => {
    const state = useEditorStore.getState();
    const uri = state.activeUri;
    if (!uri) return;
    const model = editorModelService.getModel(uri);
    const languageId =
      model?.getLanguageId() ?? editorModelService.getMeta(uri)?.languageId ?? 'plaintext';
    const next = !state.settings.wordWrapByLanguage[languageId];
    state.setWordWrapForLanguage(languageId, next);
  }, []);

  const activeConflict: EditorConflict | null = useMemo(() => {
    const openUris = new Set(tabs.map((tab) => tab.uri));
    const list = Object.values(conflicts).filter((conflict) => openUris.has(conflict.uri));
    if (list.length === 0) return null;
    return list[0];
  }, [conflicts, tabs]);

  /* ---------------------- синхронизация с деревом проекта ---------------------- */

  useEffect(() => {
    if (!projectId || !projectPath || !openedFilePath || !snapshot) return;
    const full = joinProjectPath(projectPath, openedFilePath);
    const uri = monaco.Uri.file(full).toString();
    const state = useEditorStore.getState();
    if (state.tabs.some((tab) => tab.uri === uri)) {
      if (state.activeUri !== uri) state.setActive(uri);
      return;
    }
    const requestedPath = openedFilePath;
    void documentService
      .openFile(projectId, projectPath, requestedPath, { activate: true })
      .then((openedUri) => {
        if (openedUri) return;
        // Файл не открылся (например, его переместили/удалили) — не оставляем
        // в дереве «висячий» путь, возвращаем выбор к активной вкладке.
        if (useFileTreeStore.getState().openedFilePath !== requestedPath) return;
        const editorState = useEditorStore.getState();
        const activeTab = editorState.tabs.find((tab) => tab.uri === editorState.activeUri);
        if (activeTab) useFileTreeStore.getState().openFile(activeTab.relativePath);
      });
  }, [projectId, projectPath, openedFilePath, snapshot]);

  // Переключение активной вкладки отражаем в дереве. Читаем актуальное состояние
  // стора, а не значения из замыкания: эффект синхронизации из дерева (выше) мог
  // уже переключить вкладку в этом же коммите. Иначе два эффекта перезаписывают
  // друг друга (openFile ↔ setActive) и уходят в бесконечный цикл обновлений.
  useEffect(() => {
    const state = useEditorStore.getState();
    if (!state.activeUri) return;
    const tab = state.tabs.find((item) => item.uri === state.activeUri);
    if (!tab) return;
    if (useFileTreeStore.getState().openedFilePath !== tab.relativePath) {
      useFileTreeStore.getState().openFile(tab.relativePath);
    }
  }, [activeUri, tabs]);

  /* --------------------------------- редактор --------------------------------- */

  const tryApplyReveal = useCallback((detail: PendingReveal): boolean => {
    const editor = editorRef.current;
    if (!editor) return false;
    const model = editor.getModel();
    if (!model || model.uri.toString() !== detail.uri) return false;
    try {
      if (detail.range) {
        const selection = new monaco.Selection(
          detail.range.start.line + 1,
          detail.range.start.character + 1,
          detail.range.end.line + 1,
          detail.range.end.character + 1,
        );
        editor.setSelection(selection);
        editor.revealRangeInCenterIfOutsideViewport(selection);
      } else if (detail.selectionOrPosition) {
        const target = detail.selectionOrPosition;
        if (typeof target.startLineNumber === 'number') {
          const selection =
            target.endLineNumber !== undefined
              ? new monaco.Selection(
                  target.startLineNumber,
                  target.startColumn,
                  target.endLineNumber,
                  target.endColumn,
                )
              : new monaco.Selection(
                  target.startLineNumber,
                  target.startColumn,
                  target.startLineNumber,
                  target.startColumn,
                );
          editor.setSelection(selection);
          editor.revealRangeInCenterIfOutsideViewport(selection);
        } else if (typeof target.lineNumber === 'number') {
          const position = new monaco.Position(target.lineNumber, target.column);
          editor.setPosition(position);
          editor.revealPositionInCenterIfOutsideViewport(position);
        }
      } else {
        const position = new monaco.Position(1, 1);
        editor.setPosition(position);
        editor.revealPositionInCenterIfOutsideViewport(position);
      }
      editor.focus();
      return true;
    } catch {
      return false;
    }
  }, []);

  const requestReveal = useCallback(
    (detail: PendingReveal) => {
      if (!tryApplyReveal(detail)) {
        pendingRevealRef.current = detail;
      }
    },
    [tryApplyReveal],
  );

  useEffect(() => {
    setEditorRevealHandler((uri, range) => {
      requestReveal({ uri, range });
    });
    const onWindowReveal = (event: Event) => {
      const detail = (event as CustomEvent<PendingReveal>).detail;
      if (detail?.uri) requestReveal(detail);
    };
    window.addEventListener('dev-brain:reveal-location', onWindowReveal);
    return () => {
      setEditorRevealHandler(null);
      window.removeEventListener('dev-brain:reveal-location', onWindowReveal);
    };
  }, [requestReveal]);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    applyEditorTheme(useEditorStore.getState().settings.theme);
    const editor = monaco.editor.create(element, {
      model: null,
      automaticLayout: true,
      theme: useEditorStore.getState().settings.theme,
      fontFamily: useEditorStore.getState().settings.fontFamily,
      fontSize: useEditorStore.getState().settings.fontSize,
      lineHeight: useEditorStore.getState().settings.lineHeight,
      tabSize: useEditorStore.getState().settings.tabSize,
      insertSpaces: useEditorStore.getState().settings.insertSpaces,
      minimap: { enabled: useEditorStore.getState().settings.minimap },
      wordWrap: 'off',
      bracketPairColorization: {
        enabled: useEditorStore.getState().settings.bracketPairColorization,
      },
      stickyScroll: { enabled: useEditorStore.getState().settings.stickyScroll },
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      cursorBlinking: 'smooth',
      cursorSmoothCaretAnimation: 'on',
      renderWhitespace: 'selection',
      renderLineHighlight: 'all',
      glyphMargin: true,
      overviewRulerLanes: 3,
      multiCursorModifier: 'alt',
      multiCursorMergeOverlapping: true,
      multiCursorPaste: 'spread',
      guides: {
        bracketPairs: useEditorStore.getState().settings.bracketPairColorization,
        bracketPairsHorizontal: false,
        indentation: useEditorStore.getState().settings.guides,
        highlightActiveIndentation: useEditorStore.getState().settings.guides,
        highlightActiveBracketPair: true,
      },
      padding: { top: 8, bottom: 8 },
      fixedOverflowWidgets: true,
      largeFileOptimizations: true,
      occurrencesHighlight: 'off',
      fontLigatures: false,
      scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
      suggest: {
        showSnippets: true,
        preview: true,
        showStatusBar: true,
        insertMode: 'replace',
      },
      quickSuggestions: { other: true, comments: false, strings: true },
      parameterHints: { enabled: true, cycle: true },
      lightbulb: { enabled: 'on' as any },
      inlayHints: { enabled: 'on' as any, fontSize: 11, padding: 2 },
      stickyTabStops: true,
      formatOnPaste: false,
      formatOnType: true,
      autoClosingBrackets: 'languageDefined',
      autoClosingQuotes: 'languageDefined',
      autoSurround: 'languageDefined',
      links: true,
      colorDecorators: true,
      folding: true,
      showFoldingControls: 'mouseover',
      definitionLinkOpensInPeek: false,
      unicodeHighlight: unicodeHighlightOptionsForLanguage(undefined),
    });
    editorRef.current = editor;
    const multiCursorDisposable = installWebStormMultiCursor(editor, handleMultiCursorState);

    const unicodeLanguageDisposable = editor.onDidChangeModelLanguage(() => {
      editor.updateOptions({
        unicodeHighlight: unicodeHighlightOptionsForLanguage(editor.getModel()?.getLanguageId()),
      });
    });

    const cursorDisposable = editor.onDidChangeCursorSelection((event) => {
      const position = event.selection.getPosition();
      useEditorStore.getState().setCursor({ line: position.lineNumber, column: position.column });
    });

    const runAction = (id: string) => {
      const action = editor.getAction(id);
      if (action) void action.run();
    };

    const currentCapabilities = (): Record<string, boolean> => {
      const state = useEditorStore.getState();
      const model = state.activeUri ? editorModelService.getModel(state.activeUri) : null;
      const languageId = model?.getLanguageId() ?? editorModelService.getMeta(state.activeUri ?? '')?.languageId;
      const snapshot = useLanguageRegistryStore.getState().snapshot;
      return snapshot?.languages.find((language) => language.id === languageId)?.capabilities ?? {};
    };

    const setMessage = (message: string) => {
      useEditorStore.getState().setStatusMessage(message);
      window.setTimeout(() => {
        if (useEditorStore.getState().statusMessage === message) {
          useEditorStore.getState().setStatusMessage(null);
        }
      }, 3000);
    };

    const runSaveHooks = async () => {
      const model = editor.getModel();
      if (!model) return;
      const currentSettings = useEditorStore.getState().settings;
      if (currentSettings.formatOnSave && currentCapabilities().formatting) {
        const action = editor.getAction('editor.action.formatDocument');
        if (action) await action.run();
      }
      if (currentSettings.codeActionsOnSave) {
        const client = getActiveLspClient();
        if (client?.isConnected()) {
          const fullRange = model.getFullModelRange();
          const actions: any = await client.request('textDocument/codeAction', {
            textDocument: { uri: model.uri.toString() },
            range: {
              start: { line: 0, character: 0 },
              end: {
                line: fullRange.endLineNumber - 1,
                character: fullRange.endColumn - 1,
              },
            },
            context: {
              diagnostics: [],
              triggerKind: 1,
              only: ['source.organizeImports', 'source.fixAll'],
            },
          });
          if (Array.isArray(actions)) {
            for (const action of actions) await executeLspCodeAction(action);
          }
        }
      }
    };

    actionsRef.current = {
      saveActive: async () => {
        // Ctrl+S в стиле WebStorm: явное сохранение всех буферов + пересборка языковой сессии.
        await rebuildProject();
      },
      saveAll: async () => {
        await rebuildProject();
      },
      gitNextChange: () => navigateGitChange('next'),
      gitPrevChange: () => navigateGitChange('prev'),
      closeActive: () => void closeActiveEditorTab(),
      nextTab: () => {
        switchEditorTab('next');
      },
      prevTab: () => {
        switchEditorTab('prev');
      },
      quickFiles: () => void openQuickFiles(),
      quickSymbols: () => openQuickSymbols(),
      quickOutline: () => openQuickOutline(),
      callHierarchy: () => void openCallHierarchy(),
      typeHierarchy: () => void openTypeHierarchy(),
      formatDocument: async () => {
        if (!currentCapabilities().formatting) {
          setMessage('Форматирование недоступно для этого языка');
          return;
        }
        const action = editor.getAction('editor.action.formatDocument');
        if (action) await action.run();
      },
      quickFix: async () => {
        if (!currentCapabilities().codeActions) {
          setMessage('Code actions недоступны для этого языка');
          return;
        }
        const action = editor.getAction('editor.action.quickFix');
        if (action) await action.run();
      },
      organizeImports: async () => {
        const client = getActiveLspClient();
        const model = editor.getModel();
        if (!client || !model) return;
        const range = model.getFullModelRange();
        const actions: any[] = await client.request('textDocument/codeAction', {
          textDocument: { uri: model.uri.toString() },
          range: {
            start: { line: 0, character: 0 },
            end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
          },
          context: { diagnostics: [], triggerKind: 1, only: ['source.organizeImports'] },
        }) ?? [];
        if (!actions.length) {
          setMessage('Действий организации импортов не найдено');
          return;
        }
        for (const action of actions) await executeLspCodeAction(action);
      },
      sourceFixAll: async () => {
        const client = getActiveLspClient();
        const model = editor.getModel();
        if (!client || !model) return;
        const actions: any[] = await client.request('textDocument/codeAction', {
          textDocument: { uri: model.uri.toString() },
          range: {
            start: { line: 0, character: 0 },
            end: { line: model.getLineCount() - 1, character: model.getLineMaxColumn(model.getLineCount()) - 1 },
          },
          context: { diagnostics: [], triggerKind: 1, only: ['source.fixAll'] },
        }) ?? [];
        for (const action of actions) await executeLspCodeAction(action);
      },
      renameSymbol: async () => {
        if (!currentCapabilities().rename) {
          setMessage('Переименование недоступно для этого языка');
          return;
        }
        const action = editor.getAction('editor.action.rename');
        if (action) await action.run();
      },
      goToDefinition: () => runAction('editor.action.revealDefinition'),
      peekDefinition: () => runAction('editor.action.peekDefinition'),
      findReferences: () => runAction('editor.action.referenceSearch.trigger'),
      quickDocumentation: () => runAction('editor.action.showHover'),
      selectionExpand: () => runAction('editor.action.smartSelect.expand'),
      selectionShrink: () => runAction('editor.action.smartSelect.shrink'),
      commandPalette: () => runAction('editor.action.quickCommand'),
      goToLine: () => runAction('editor.action.gotoLine'),
      deleteLine: () => runAction('editor.action.deleteLines'),
      moveLineUp: () => runAction('editor.action.moveLinesUpAction'),
      moveLineDown: () => runAction('editor.action.moveLinesDownAction'),
      toggleProblems: () => useProblemsStore.getState().togglePanel(),
      toggleOutline: () => useEditorStore.getState().setOutlineOpen(!useEditorStore.getState().outlineOpen),
      toggleWordWrap,
      toggleComment: () => runAction('editor.action.commentLine'),
      addCursorAbove: () => {
        editor.trigger('dev-brain', 'editor.action.insertCursorAbove', null);
      },
      addCursorBelow: () => {
        editor.trigger('dev-brain', 'editor.action.insertCursorBelow', null);
      },
    };

    const register = (
      id: string,
      label: string,
      actionKey: string,
      options: { keybindings?: number[]; contextMenuGroupId?: string; contextMenuOrder?: number } = {},
    ) => {
      editor.addAction({
        id,
        label,
        keybindings: options.keybindings,
        contextMenuGroupId: options.contextMenuGroupId,
        contextMenuOrder: options.contextMenuOrder,
        run: () => {
          void actionsRef.current[actionKey]?.();
        },
      });
    };

    const ctrl = monaco.KeyMod.CtrlCmd;
    const shift = monaco.KeyMod.Shift;
    const alt = monaco.KeyMod.Alt;
    const key = (code: number) => code;

    register('dev-brain.save', 'Сохранить файл', 'saveActive', {
      keybindings: [ctrl | key(monaco.KeyCode.KeyS)],
    });
    register('dev-brain.saveAll', 'Сохранить все файлы', 'saveAll', {
      keybindings: [ctrl | shift | key(monaco.KeyCode.KeyS)],
    });
    register('dev-brain.closeTab', 'Закрыть вкладку', 'closeActive', {
      keybindings: [ctrl | key(monaco.KeyCode.KeyW), ctrl | key(monaco.KeyCode.F4)],
    });
    register('dev-brain.nextTab', 'Следующая вкладка', 'nextTab', {
      keybindings: [ctrl | key(monaco.KeyCode.Tab), ctrl | key(monaco.KeyCode.PageDown)],
    });
    register('dev-brain.prevTab', 'Предыдущая вкладка', 'prevTab', {
      keybindings: [ctrl | shift | key(monaco.KeyCode.Tab), ctrl | key(monaco.KeyCode.PageUp)],
    });
    register('dev-brain.quickOpenFiles', 'Быстрый переход к файлу', 'quickFiles', {
      keybindings: [ctrl | key(monaco.KeyCode.KeyP)],
    });
    register('dev-brain.workspaceSymbols', 'Поиск символа в проекте', 'quickSymbols', {
      keybindings: [ctrl | key(monaco.KeyCode.KeyT)],
    });
    register('dev-brain.documentOutline', 'Символы текущего файла', 'quickOutline', {
      keybindings: [ctrl | shift | key(monaco.KeyCode.KeyO)],
    });
    register('dev-brain.callHierarchy', 'Иерархия вызовов', 'callHierarchy', {
      keybindings: [ctrl | alt | key(monaco.KeyCode.KeyH)],
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 20,
    });
    register('dev-brain.typeHierarchy', 'Иерархия типов', 'typeHierarchy', {
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 21,
    });
    register('dev-brain.formatDocument', 'Форматировать документ', 'formatDocument', {
      keybindings: [shift | alt | key(monaco.KeyCode.KeyF)],
      contextMenuGroupId: '1_modification',
      contextMenuOrder: 1.1,
    });
    register('dev-brain.quickFix', 'Быстрое исправление (Quick Fix)', 'quickFix', {
      keybindings: [ctrl | key(monaco.KeyCode.Digit1)],
      contextMenuGroupId: '1_modification',
      contextMenuOrder: 1.2,
    });
    register('dev-brain.organizeImports', 'Организовать импорты', 'organizeImports', {
      contextMenuGroupId: '1_modification',
      contextMenuOrder: 1.3,
    });
    register('dev-brain.sourceFixAll', 'Исправить все проблемы (Fix All)', 'sourceFixAll', {
      contextMenuGroupId: '1_modification',
      contextMenuOrder: 1.4,
    });
    register('dev-brain.renameSymbol', 'Переименовать символ', 'renameSymbol', {
      keybindings: [key(monaco.KeyCode.F2)],
      contextMenuGroupId: '1_modification',
      contextMenuOrder: 1.5,
    });
    register('dev-brain.goToDefinition', 'Перейти к определению', 'goToDefinition', {
      keybindings: [key(monaco.KeyCode.F12)],
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 1.1,
    });
    register('dev-brain.quickDocumentation', 'Быстрая документация', 'quickDocumentation', {
      keybindings: [ctrl | key(monaco.KeyCode.KeyQ)],
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 1.05,
    });
    register('dev-brain.peekDefinition', 'Показать определение (Peek)', 'peekDefinition', {
      keybindings: [alt | key(monaco.KeyCode.F12)],
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 1.2,
    });
    register('dev-brain.findReferences', 'Найти все ссылки', 'findReferences', {
      keybindings: [shift | key(monaco.KeyCode.F12)],
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 1.3,
    });
    register('dev-brain.selectionExpand', 'Расширить выделение', 'selectionExpand', {
      keybindings: [shift | alt | key(monaco.KeyCode.RightArrow)],
    });
    register('dev-brain.selectionShrink', 'Сузить выделение', 'selectionShrink', {
      keybindings: [shift | alt | key(monaco.KeyCode.LeftArrow)],
    });
    register('dev-brain.commandPalette', 'Палитра команд', 'commandPalette', {
      keybindings: [key(monaco.KeyCode.F1), ctrl | shift | key(monaco.KeyCode.KeyP)],
    });
    register('dev-brain.goToLine', 'Перейти к строке', 'goToLine', {
      keybindings: [ctrl | key(monaco.KeyCode.KeyG)],
    });
    register('dev-brain.toggleProblems', 'Показать/скрыть панель проблем', 'toggleProblems', {
      keybindings: [ctrl | shift | key(monaco.KeyCode.KeyM)],
    });
    register('dev-brain.toggleOutline', 'Показать/скрыть структуру файла', 'toggleOutline', {});
    register('dev-brain.toggleWordWrap', 'Перенос длинных строк (Word Wrap)', 'toggleWordWrap', {
      keybindings: [alt | key(monaco.KeyCode.KeyZ)],
    });
    register('dev-brain.deleteLine', 'Удалить строку', 'deleteLine', {
      keybindings: [ctrl | key(monaco.KeyCode.KeyY)],
      contextMenuGroupId: '1_modification',
      contextMenuOrder: 2.1,
    });
    register('dev-brain.moveLineUp', 'Переместить строку вверх', 'moveLineUp', {
      keybindings: [alt | key(monaco.KeyCode.UpArrow)],
    });
    register('dev-brain.moveLineDown', 'Переместить строку вниз', 'moveLineDown', {
      keybindings: [alt | key(monaco.KeyCode.DownArrow)],
    });
    register('dev-brain.gitNextChange', 'Git: следующее изменение в файле', 'gitNextChange', {
      keybindings: [
        ctrl | shift | alt | key(monaco.KeyCode.DownArrow),
        ctrl | shift | alt | key(monaco.KeyCode.RightArrow),
      ],
    });
    register('dev-brain.gitPrevChange', 'Git: предыдущее изменение в файле', 'gitPrevChange', {
      keybindings: [
        ctrl | shift | alt | key(monaco.KeyCode.UpArrow),
        ctrl | shift | alt | key(monaco.KeyCode.LeftArrow),
      ],
    });
    register('dev-brain.addCursorAbove', 'Клонировать курсор выше', 'addCursorAbove');
    register('dev-brain.addCursorBelow', 'Клонировать курсор ниже', 'addCursorBelow');

    const unsetExplicitSaveHook = setExplicitSavePrepareHook(runSaveHooks);

    const reloadUnsubscribe = onEditorReload((event) => {
      const currentEditor = editorRef.current;
      if (!currentEditor) return;
      const model = currentEditor.getModel();
      if (!model || model.uri.toString() !== event.uri) return;
      if (event.phase === 'before') {
        savedReloadStateRef.current = {
          position: currentEditor.getPosition() ?? null,
          selection: currentEditor.getSelection() ?? null,
          scrollTop: currentEditor.getScrollTop(),
        };
      } else {
        const saved = savedReloadStateRef.current;
        savedReloadStateRef.current = null;
        window.setTimeout(() => {
          const nextEditor = editorRef.current;
          if (!nextEditor || !saved) return;
          if (nextEditor.getModel()?.uri.toString() !== event.uri) return;
          if (saved.selection) nextEditor.setSelection(saved.selection);
          else if (saved.position) nextEditor.setPosition(saved.position);
          nextEditor.setScrollTop(saved.scrollTop);
        }, 0);
      }
    });

    return () => {
      unsetExplicitSaveHook();
      reloadUnsubscribe();
      multiCursorDisposable.dispose();
      unicodeLanguageDisposable.dispose();
      cursorDisposable.dispose();
      const model = editor.getModel();
      if (model) editorViewStates.set(model.uri.toString(), editor.saveViewState());
      editor.dispose();
      editorRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Обновление опций редактора при смене настроек.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    applyEditorTheme(settings.theme);
    editor.updateOptions({
      theme: settings.theme,
      fontFamily: settings.fontFamily,
      fontSize: settings.fontSize,
      fontLigatures: false,
      lineHeight: settings.lineHeight,
      tabSize: settings.tabSize,
      insertSpaces: settings.insertSpaces,
      minimap: { enabled: settings.minimap },
      wordWrap: activeWordWrap ? 'on' : 'off',
      bracketPairColorization: { enabled: settings.bracketPairColorization },
      guides: {
        bracketPairs: settings.bracketPairColorization,
        bracketPairsHorizontal: false,
        indentation: settings.guides,
        highlightActiveIndentation: settings.guides,
        highlightActiveBracketPair: true,
      },
      stickyScroll: { enabled: settings.stickyScroll },
    });
  }, [settings, activeWordWrap]);

  // Переключение модели активной вкладки.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const previous = editor.getModel();
    const nextUri = activeUri;
    const nextMeta = nextUri ? editorModelService.getMeta(nextUri) : undefined;
    const nextModel = nextUri && !nextMeta?.binary ? editorModelService.getModel(nextUri) : null;
    if (previous && !previous.isDisposed() && previous !== nextModel) {
      const viewState = editor.saveViewState();
      if (viewState) editorViewStates.set(previous.uri.toString(), viewState);
    }
    if (editor.getModel() !== nextModel) {
      editor.setModel(nextModel);
      if (nextModel && nextUri) {
        const viewState = editorViewStates.get(nextUri);
        if (viewState) {
          editor.restoreViewState(viewState);
        } else {
          // Файл ещё не открывали — ставим курсор в начало файла.
          editor.setPosition(new monaco.Position(1, 1));
          editor.setScrollTop(0);
          editor.setScrollLeft(0);
        }
        const pendingRelative = pendingFocusRef.current;
        const matchesPending =
          pendingRelative !== null && pendingRelative === nextMeta?.relativePath;
        if (matchesPending) pendingFocusRef.current = null;
        // При первом монтировании (например, после Alt+1) не перехватываем фокус у дерева.
        if (previous !== null || matchesPending) editor.focus();
      }
    }
    editor.updateOptions({
      readOnly: Boolean(nextMeta?.truncated),
      unicodeHighlight: unicodeHighlightOptionsForLanguage(
        nextModel?.getLanguageId() ?? nextMeta?.languageId,
      ),
    });
    if (pendingRevealRef.current && pendingRevealRef.current.uri === nextUri) {
      const pending = pendingRevealRef.current;
      window.requestAnimationFrame(() => {
        if (tryApplyReveal(pending)) {
          if (pendingRevealRef.current === pending) pendingRevealRef.current = null;
        }
      });
    }
  }, [activeUri, tabs, tryApplyReveal]);

  // Запрос фокуса из других частей интерфейса (Enter/Esc в дереве файлов и т.п.).
  useEffect(() => {
    if (!focusRequest) return;
    const editor = editorRef.current;
    const state = useEditorStore.getState();
    const activeTab = state.tabs.find((tab) => tab.uri === state.activeUri);
    const requested = focusRequest.relativePath;
    if (requested && activeTab?.relativePath !== requested) {
      pendingFocusRef.current = requested;
      return;
    }
    if (editor?.getModel()) {
      pendingFocusRef.current = null;
      if (focusRequest.line) {
        editor.setPosition(
          new monaco.Position(focusRequest.line, focusRequest.column ?? 1),
        );
        editor.revealLineInCenterIfOutsideViewport(focusRequest.line);
      }
      editor.focus();
    } else if (requested) {
      pendingFocusRef.current = requested;
    }
  }, [focusRequest]);

  // Загрузка HEAD-версии активного файла и расчёт git-изменений.
  useEffect(() => {
    if (!projectId || !activeUri || !activeRelativePath) {
      gitHeadRef.current = null;
      recomputeGitChanges(activeUri ?? '', null);
      return;
    }
    if (activeGitStatus === 'ignored') {
      gitHeadRef.current = { uri: activeUri, content: null };
      recomputeGitChanges(activeUri, null);
      return;
    }
    let cancelled = false;
    gitHeadRef.current = null;
    recomputeGitChanges(activeUri, null);
    void (async () => {
      try {
        const result = await api<ProjectGitHeadContent>(
          `/projects/${projectId}/git-head-content?path=${encodeURIComponent(activeRelativePath)}`,
        );
        if (cancelled) return;
        const head = result.isGitRepository && !result.binary ? result.content : null;
        gitHeadRef.current = { uri: activeUri, content: head };
        recomputeGitChanges(activeUri, head);
      } catch {
        if (cancelled) return;
        gitHeadRef.current = { uri: activeUri, content: null };
        recomputeGitChanges(activeUri, null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    projectId,
    activeUri,
    activeRelativePath,
    activeGitStatus,
    gitHeadRevision,
    recomputeGitChanges,
  ]);

  // Глобальная команда перехода по Git-изменениям (Ctrl+Shift+Alt+стрелки).
  useEffect(() => {
    const onGitChange = (event: Event) => {
      const direction = (event as CustomEvent<{ direction?: 'next' | 'prev' }>).detail
        ?.direction;
      if (direction === 'next' || direction === 'prev') {
        navigateGitChange(direction);
      }
    };
    window.addEventListener('dev-brain:git-change', onGitChange);
    return () => window.removeEventListener('dev-brain:git-change', onGitChange);
  }, [navigateGitChange]);

  // Обновляем базовую версию HEAD при возврате фокуса на окно (могли переключить ветку/сделать коммит).
  useEffect(() => {
    const onFocus = () => {
      if (useEditorStore.getState().activeUri) {
        setGitHeadRevision((value) => value + 1);
      }
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  // Пересчитываем git-изменения при наборе текста в активном буфере (с коротким дебаунсом).
  useEffect(() => {
    let timer: number | null = null;
    const off = editorModelService.onDidChangeContent((event) => {
      if (event.uri !== useEditorStore.getState().activeUri) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        if (useEditorStore.getState().activeUri !== event.uri) return;
        const head = gitHeadRef.current?.uri === event.uri ? gitHeadRef.current.content : null;
        recomputeGitChanges(event.uri, head);
      }, 180);
    });
    return () => {
      off();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [recomputeGitChanges]);

  // Применяем декорации git-изменений к модели активного файла.
  useEffect(() => {
    const decorationMap = gitDecorationIdsRef.current;
    for (const [uri, ids] of Array.from(decorationMap.entries())) {
      if (uri === activeUri) continue;
      const model = editorModelService.getModel(uri);
      if (model) {
        try {
          model.deltaDecorations(ids, []);
        } catch {
          // модель могла быть освобождена
        }
      }
      decorationMap.delete(uri);
    }
    if (!activeUri) return;
    // Пока HEAD для нового активного файла не загружен, не применяем чужие изменения.
    if (!gitHeadRef.current || gitHeadRef.current.uri !== activeUri) return;
    const model = editorModelService.getModel(activeUri);
    if (!model) return;
    const previous = decorationMap.get(activeUri) ?? [];
    try {
      const decorations = buildGitDecorations(model, gitChanges);
      const ids = model.deltaDecorations(previous, decorations);
      decorationMap.set(activeUri, ids);
    } catch {
      // декорации не должны ломать редактор
    }
  }, [activeUri, gitChanges, tabs]);

  useEffect(() => {
    const off = editorModelService.onDidCloseModel((uri) => {
      gitDecorationIdsRef.current.delete(uri);
      editorViewStates.delete(uri);
    });
    return off;
  }, []);

  // Реакция на обновление модели (например, после подгрузки грамматик).
  useEffect(
    () =>
      editorModelService.onDidChangeContent(() => {
        setSymbolsRevision((value) => value + 1);
      }),
    [],
  );

  /* ------------------------------ Outline / breadcrumbs ------------------------------ */

  useEffect(() => {
    let cancelled = false;
    if (!activeUri) {
      setOutlineSymbols([]);
      return;
    }
    setOutlineLoading(true);
    const timer = window.setTimeout(async () => {
      const client = getActiveLspClient();
      if (!client || client.getState() !== 'connected') {
        if (!cancelled) {
          setOutlineSymbols([]);
          setOutlineLoading(false);
        }
        return;
      }
      const result = await client.request('textDocument/documentSymbol', {
        textDocument: { uri: activeUri },
      });
      if (cancelled) return;
      const normalized = Array.isArray(result) ? (result as any[]) : [];
      const converted: OutlineSymbol[] = [];
      const convert = (item: any): OutlineSymbol | null => {
        const range = item.range ?? item.location?.range;
        if (!range) return null;
        return {
          name: String(item.name ?? ''),
          detail: item.detail ?? item.containerName ?? undefined,
          kind: Number(item.kind ?? 12),
          range,
          selectionRange: item.selectionRange ?? range,
          children: Array.isArray(item.children)
            ? (item.children.map(convert).filter(Boolean) as OutlineSymbol[])
            : undefined,
        };
      };
      for (const item of normalized) {
        const symbol = convert(item);
        if (symbol) converted.push(symbol);
      }
      setOutlineSymbols(converted);
      setOutlineLoading(false);
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeUri, symbolsRevision, lspState]);

  const breadcrumbs = useMemo(() => {
    const segments = (activeTab?.relativePath ?? '').split('/').filter(Boolean);
    const result: Array<{ label: string; depth: number }> = segments.map((label, index) => ({
      label,
      depth: index,
    }));
    const line = (cursor?.line ?? 1) - 1;
    let bestPath: OutlineSymbol[] = [];
    const visit = (items: OutlineSymbol[], path: OutlineSymbol[]) => {
      for (const item of items) {
        const range = item.range ?? item.selectionRange;
        if (!range) continue;
        if (line >= range.start.line && line <= range.end.line) {
          const nextPath = [...path, item];
          if (nextPath.length >= bestPath.length) bestPath = nextPath;
          if (item.children?.length) visit(item.children, nextPath);
        }
      }
    };
    visit(outlineSymbols, []);
    return {
      file: result,
      symbols: bestPath.map((symbol) => symbol.name),
    };
  }, [activeTab?.relativePath, cursor?.line, outlineSymbols]);

  /* ---------------------------------- проблемы ---------------------------------- */

  const problemCounts = useMemo(() => {
    let errors = 0;
    let warnings = 0;
    let total = 0;
    for (const diagnostics of Object.values(byUri)) {
      for (const diagnostic of diagnostics) {
        total += 1;
        if (diagnostic.severity === 1) errors += 1;
        else if (diagnostic.severity === 2) warnings += 1;
      }
    }
    return { errors, warnings, total };
  }, [byUri]);

  const activeFileProblems = useMemo(() => {
    if (!activeUri) return 0;
    return (byUri[activeUri] ?? []).length;
  }, [byUri, activeUri]);

  const revealProblem = useCallback(
    async (item: ProblemItem) => {
      if (!projectId || !projectPath) return;
      const relative = uriToRelative(projectPath, item.uri) ?? item.relativePath;
      const uri = await documentService.openFile(projectId, projectPath, relative, { activate: true });
      if (!uri) return;
      requestReveal({ uri: item.uri, range: rangeFromProblem(item) });
      window.setTimeout(() => requestReveal({ uri: item.uri, range: rangeFromProblem(item) }), 60);
    },
    [projectId, projectPath, requestReveal],
  );

  const revealOutlineSymbol = useCallback(
    (symbol: OutlineSymbol) => {
      const range = symbol.selectionRange ?? symbol.range;
      if (!activeUri) return;
      requestReveal({ uri: activeUri, range });
    },
    [activeUri, requestReveal],
  );

  /* --------------------------------- Quick Open --------------------------------- */

  const openQuickFiles = useCallback(async () => {
    if (!projectId || !projectPath) return;
    setQuick({
      mode: 'files',
      title: 'Быстрый переход к файлу',
      placeholder: 'Имя или путь файла…',
      items: [],
      loading: true,
      filterLocally: true,
      emptyText: 'Файлы не найдены',
    });
    try {
      let items = fileIndexRef.current?.projectId === projectId ? fileIndexRef.current.items : null;
      if (!items) {
        const result = await api<{ files: Array<{ path: string; name: string }> }>(
          `/projects/${projectId}/file-index`,
        );
        items = (result.files ?? []).map((file) => ({
          id: file.path,
          label: file.name,
          detail: file.path,
          icon: 'file' as const,
          action: () => {
            void documentService.openFile(projectId, projectPath, file.path, { activate: true });
          },
        }));
        fileIndexRef.current = { projectId, items };
      }
      setQuick((current) =>
        current?.mode === 'files' ? { ...current, items: items ?? [], loading: false } : current,
      );
    } catch (error) {
      setQuick(null);
      useEditorStore
        .getState()
        .setStatusMessage(error instanceof Error ? error.message : 'Не удалось получить список файлов');
    }
  }, [projectId, projectPath]);

  const openQuickOutline = useCallback(() => {
    if (!activeUri) return;
    const flat = flattenOutlineItems(outlineSymbols);
    const items: QuickOpenItem[] = flat.map(({ symbol }, index) => ({
      id: `outline:${index}:${symbol.name}:${symbol.range.start.line}`,
      label: symbol.name,
      detail: symbolKindLabel(symbol.kind),
      description: `строка ${(symbol.selectionRange ?? symbol.range).start.line + 1}`,
      icon: 'symbol',
      action: () => revealOutlineSymbol(symbol),
    }));
    setQuick({
      mode: 'outline',
      title: 'Символы файла',
      placeholder: 'Фильтр по имени символа…',
      items,
      loading: false,
      filterLocally: true,
      emptyText: 'В этом файле символы не найдены',
    });
  }, [activeUri, outlineSymbols, revealOutlineSymbol]);

  const searchWorkspaceSymbols = useCallback(
    async (query: string) => {
      const seq = ++quickSeqRef.current;
      setQuick((current) =>
        current?.mode === 'symbols' ? { ...current, loading: true } : current,
      );
      const client = getActiveLspClient();
      if (!client || !projectPath) {
        setQuick((current) =>
          current?.mode === 'symbols' ? { ...current, loading: false, items: [] } : current,
        );
        return;
      }
      const result = await client.request('workspace/symbol', { query });
      if (seq !== quickSeqRef.current) return;
      const symbols = Array.isArray(result) ? result : [];
      const items: QuickOpenItem[] = symbols
        .filter((symbol: any) => symbol?.location?.uri)
        .slice(0, 300)
        .map((symbol: any, index: number) => ({
          id: `symbol:${index}:${symbol.name}:${symbol.location.uri}:${symbol.location.range?.start?.line}`,
          label: symbol.name,
          detail: symbol.containerName ?? '',
          description: uriToRelative(projectPath, symbol.location.uri) ?? symbol.location.uri,
          icon: 'symbol',
          action: () => {
            void openLspUri(symbol.location.uri, symbol.location.range);
          },
        }));
      setQuick((current) =>
        current?.mode === 'symbols'
          ? { ...current, loading: false, items }
          : current,
      );
    },
    [projectPath],
  );

  const openQuickSymbols = useCallback(() => {
    setQuick({
      mode: 'symbols',
      title: 'Символы проекта',
      placeholder: 'Имя символа…',
      items: [],
      loading: true,
      filterLocally: false,
      emptyText: 'Символы не найдены (проверьте статус языкового сервера)',
    });
    void searchWorkspaceSymbols('');
  }, [searchWorkspaceSymbols]);

  const openCallHierarchy = useCallback(async () => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    const client = getActiveLspClient();
    if (!editor || !model || !client) return;
    const position = editor.getPosition();
    if (!position) return;
    setQuick({
      mode: 'hierarchy',
      title: 'Иерархия вызовов',
      placeholder: 'Фильтр…',
      items: [],
      loading: true,
      filterLocally: true,
      emptyText: 'Иерархия вызовов недоступна в этой позиции',
    });
    try {
      const prepared = await client.request('textDocument/prepareCallHierarchy', {
        textDocument: { uri: model.uri.toString() },
        position: toLspPosition(position),
      });
      const items: QuickOpenItem[] = [];
      const roots = Array.isArray(prepared) ? prepared : [];
      for (const root of roots) {
        items.push({
          id: `call-self:${root.name}:${root.uri}:${root.range?.start?.line}`,
          label: root.name,
          detail: `текущий символ (${root.detail ?? symbolKindLabel(root.kind)})`,
          description: uriToRelative(projectPath ?? '', root.uri) ?? root.uri,
          icon: 'hierarchy',
          action: () => void openLspUri(root.uri, root.selectionRange ?? root.range),
        });
        const incoming = await client.request('callHierarchy/incomingCalls', { item: root });
        for (const call of Array.isArray(incoming) ? incoming : []) {
          const from = call?.from;
          if (!from?.uri) continue;
          const ranges = Array.isArray(call.fromRanges) ? call.fromRanges : [];
          items.push({
            id: `call-in:${from.name}:${from.uri}:${from.selectionRange?.start?.line}:${items.length}`,
            label: `← ${from.name}`,
            detail: `вызывается из ${ranges.length || 1} мест`,
            description: uriToRelative(projectPath ?? '', from.uri) ?? from.uri,
            icon: 'hierarchy',
            action: () => {
              const range = ranges[0] ?? from.selectionRange ?? from.range;
              void openLspUri(from.uri, range);
            },
          });
        }
        const outgoing = await client.request('callHierarchy/outgoingCalls', { item: root });
        for (const call of Array.isArray(outgoing) ? outgoing : []) {
          const to = call?.to;
          if (!to?.uri) continue;
          const ranges = Array.isArray(call.fromRanges) ? call.fromRanges : [];
          items.push({
            id: `call-out:${to.name}:${to.uri}:${to.selectionRange?.start?.line}:${items.length}`,
            label: `→ ${to.name}`,
            detail: `вызывает (${ranges.length || 1} раз)`,
            description: uriToRelative(projectPath ?? '', to.uri) ?? to.uri,
            icon: 'hierarchy',
            action: () => {
              const range = to.selectionRange ?? to.range;
              void openLspUri(to.uri, range);
            },
          });
        }
      }
      setQuick((current) =>
        current?.mode === 'hierarchy' ? { ...current, items, loading: false } : current,
      );
    } catch {
      setQuick((current) =>
        current?.mode === 'hierarchy' ? { ...current, loading: false } : current,
      );
    }
  }, [projectPath]);

  const openTypeHierarchy = useCallback(async () => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    const client = getActiveLspClient();
    if (!editor || !model || !client) return;
    const position = editor.getPosition();
    if (!position) return;
    setQuick({
      mode: 'hierarchy',
      title: 'Иерархия типов',
      placeholder: 'Фильтр…',
      items: [],
      loading: true,
      filterLocally: true,
      emptyText: 'Иерархия типов недоступна в этой позиции',
    });
    try {
      const prepared = await client.request('textDocument/prepareTypeHierarchy', {
        textDocument: { uri: model.uri.toString() },
        position: toLspPosition(position),
      });
      const items: QuickOpenItem[] = [];
      for (const root of Array.isArray(prepared) ? prepared : []) {
        items.push({
          id: `type-self:${root.name}:${root.uri}:${items.length}`,
          label: root.name,
          detail: 'текущий тип',
          description: uriToRelative(projectPath ?? '', root.uri) ?? root.uri,
          icon: 'hierarchy',
          action: () => void openLspUri(root.uri, root.selectionRange ?? root.range),
        });
        const supers = await client.request('typeHierarchy/supertypes', { item: root });
        for (const superType of Array.isArray(supers) ? supers : []) {
          if (!superType?.uri) continue;
          items.push({
            id: `type-super:${superType.name}:${superType.uri}:${items.length}`,
            label: `↑ ${superType.name}`,
            detail: 'базовый тип',
            description: uriToRelative(projectPath ?? '', superType.uri) ?? superType.uri,
            icon: 'hierarchy',
            action: () => void openLspUri(superType.uri, superType.selectionRange ?? superType.range),
          });
        }
        const subs = await client.request('typeHierarchy/subtypes', { item: root });
        for (const subType of Array.isArray(subs) ? subs : []) {
          if (!subType?.uri) continue;
          items.push({
            id: `type-sub:${subType.name}:${subType.uri}:${items.length}`,
            label: `↓ ${subType.name}`,
            detail: 'наследник',
            description: uriToRelative(projectPath ?? '', subType.uri) ?? subType.uri,
            icon: 'hierarchy',
            action: () => void openLspUri(subType.uri, subType.selectionRange ?? subType.range),
          });
        }
      }
      setQuick((current) =>
        current?.mode === 'hierarchy' ? { ...current, items, loading: false } : current,
      );
    } catch {
      setQuick((current) =>
        current?.mode === 'hierarchy' ? { ...current, loading: false } : current,
      );
    }
  }, [projectPath]);

  // Действия Composer всегда обращаются к актуальным обработчикам.
  actionsRef.current.quickFiles = () => void openQuickFiles();
  actionsRef.current.quickSymbols = () => openQuickSymbols();
  actionsRef.current.quickOutline = () => openQuickOutline();
  actionsRef.current.callHierarchy = () => void openCallHierarchy();
  actionsRef.current.typeHierarchy = () => void openTypeHierarchy();

  /* ---------------------------------- UI helpers ---------------------------------- */

  const copyFullPath = async () => {
    if (!projectPath || !activeTab) return;
    try {
      await navigator.clipboard.writeText(joinProjectPath(projectPath, activeTab.relativePath));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // буфер обмена недоступен
    }
  };

  const toggleInlayHints = () => {
    const next = !settings.inlayHints;
    useEditorStore.getState().updateSettings({ inlayHints: next });
    fireInlayHintsChanged();
  };

  const toggleSemanticHighlighting = () => {
    const next = !settings.semanticHighlighting;
    useEditorStore.getState().updateSettings({ semanticHighlighting: next });
    fireSemanticTokensChanged();
  };

  const conflictAction = async (conflict: EditorConflict, action: 'reload' | 'overwrite' | 'close') => {
    if (!projectId) return;
    if (action === 'close') {
      const wasDirty = editorModelService.isDirty(conflict.uri);
      // Отбрасываем черновик и снимаем dirty-флаг, чтобы не спрашивать подтверждение повторно.
      documentService.discardDraft(conflict.uri);
      if (wasDirty) editorModelService.markSaved(conflict.uri);
      await documentService.closeTab(conflict.uri);
      return;
    }
    if (action === 'reload') {
      await documentService.resolveConflictReload(projectId, conflict.uri);
      return;
    }
    await documentService.overwriteConflict(projectId, conflict.uri);
  };

  const activeError = activeUri ? errors[activeUri] : undefined;
  const activeLoading = tabs.length === 0 && openedFilePath ? Boolean(editorState.loading[openedFilePath]) : false;
  const serverStatus = languageDto?.servers
    .map((server) => providerStatuses[`${server.packId}:${server.id}`] ?? server)
    .find((server) => server.status !== 'stopped');
  const serverStatusLabel = serverStatus
    ? `${serverStatus.name}: ${serverStatus.status}${serverStatus.message ? ` (${serverStatus.message})` : ''}`
    : languageDto
      ? 'встроенный провайдер'
      : 'нет языковой поддержки';
  const lspColor =
    lspState === 'connected'
      ? 'bg-emerald-400'
      : lspState === 'connecting' || lspState === 'initializing'
        ? 'bg-amber-400'
        : 'bg-red-400';

  return (
    <div className="flex h-full min-w-0 flex-col bg-[#1d1d26]">
      {/* Вкладки */}
      {!hideTabs && (
      <div
        data-editor-tabs="true"
        className="flex h-9 shrink-0 items-stretch border-b border-black/40 bg-[#2c2c3b]"
      >
        <div className="flex min-w-0 flex-1 items-stretch overflow-x-auto">
          {tabs.map((tab) => {
            const active = tab.uri === activeUri;
            const isDirty = Boolean(dirty[tab.uri]);
            return (
              <div
                key={tab.uri}
                role="tab"
                aria-selected={active}
                title={tab.relativePath}
                onClick={() => useEditorStore.getState().setActive(tab.uri)}
                onAuxClick={(event) => {
                  if (event.button === 1) void documentService.closeTab(tab.uri);
                }}
                className={`group flex min-w-[110px] max-w-[220px] shrink-0 cursor-pointer items-center gap-1.5 border-r border-black/30 px-2.5 text-xs transition ${
                  active
                    ? 'bg-[#343445] text-[#d0d0d9]'
                    : 'bg-[#2c2c3b] text-slate-400 hover:bg-[#3a384d] hover:text-[#d0d0d9]'
                }`}
              >
                {active && (
                  <span className="absolute bottom-0 h-[2px] w-full bg-blue-500" style={{ position: 'relative', width: 0 }} />
                )}
                <FileTypeIcon name={tab.name} type="file" size={14} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate">{tab.name}</span>
                {isDirty && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-blue-400" title="Не сохранено" />}
                <button
                  type="button"
                  title="Закрыть вкладку (Ctrl+W, Ctrl+F4)"
                  aria-label={`Закрыть ${tab.name}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    void documentService.closeTab(tab.uri);
                  }}
                  className="rounded p-0.5 text-slate-500 opacity-70 transition hover:bg-white/10 hover:text-white group-hover:opacity-100"
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>
        <div className="flex shrink-0 items-center gap-0.5 border-l border-black/30 px-1">
          <button
            type="button"
            title="Сохранить и пересобрать (Ctrl+S)"
            onClick={() => void actionsRef.current.saveActive?.()}
            className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <Save size={14} />
          </button>
          <button
            type="button"
            title="Быстрый переход к файлу (Ctrl+P)"
            onClick={() => void openQuickFiles()}
            className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <FolderOpen size={14} />
          </button>
          <button
            type="button"
            title="Структура файла"
            onClick={() => useEditorStore.getState().setOutlineOpen(!outlineOpen)}
            className={`rounded p-1 transition hover:bg-white/10 hover:text-white ${
              outlineOpen ? 'text-blue-300' : 'text-slate-400'
            }`}
          >
            <ListTree size={14} />
          </button>
          <button
            type="button"
            title="Проблемы (Ctrl+Shift+M)"
            onClick={() => toggleProblemsPanel()}
            className={`relative rounded p-1 transition hover:bg-white/10 hover:text-white ${
              problemsPanelOpen ? 'text-blue-300' : 'text-slate-400'
            }`}
          >
            <PanelBottom size={14} />
            {problemCounts.total > 0 && (
              <span className="absolute -right-0.5 -top-0.5 min-w-3 rounded-full bg-red-600 px-0.5 text-center text-[8px] font-semibold leading-3 text-white">
                {problemCounts.total > 99 ? '99+' : problemCounts.total}
              </span>
            )}
          </button>
          <button
            type="button"
            title="Языки и языковые серверы"
            onClick={() => setDialogOpen(true)}
            className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <Globe2 size={14} />
          </button>
          <button
            type="button"
            title="Настройки редактора"
            onClick={() => setDialogOpen(true)}
            className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <Settings size={14} />
          </button>
        </div>
      </div>
      )}

      {/* Хлебные крошки */}
      <div className="flex h-7 shrink-0 items-center gap-1 overflow-hidden border-b border-black/30 bg-[#1d1d26] px-3 text-[11px] text-slate-500">
        {activeTab ? (
          <>
            <FileTypeIcon name={activeTab.name} type="file" size={13} className="shrink-0" />
            {breadcrumbs.file.map((segment, index) => (
              <span key={`${segment.label}:${index}`} className="flex min-w-0 items-center gap-1">
                {index > 0 && <span className="text-slate-700">/</span>}
                <span
                  className={`max-w-[160px] truncate ${
                    index === breadcrumbs.file.length - 1 ? 'text-slate-300' : ''
                  }`}
                >
                  {segment.label}
                </span>
              </span>
            ))}
            {breadcrumbs.symbols.length > 0 && (
              <>
                <span className="mx-1 text-slate-700">›</span>
                {breadcrumbs.symbols.map((name, index) => (
                  <span key={`${name}:${index}`} className="flex min-w-0 items-center gap-1">
                    {index > 0 && <span className="text-slate-700">›</span>}
                    <span className="max-w-[180px] truncate text-slate-400">{name}</span>
                  </span>
                ))}
              </>
            )}
            <span className="ml-auto flex shrink-0 items-center gap-2 text-[10px] text-slate-600">
              {activeIsMarkdown && (
                <span
                  className="mr-1 flex items-center gap-0.5 border-r border-slate-700/70 pr-2"
                  role="group"
                  aria-label="Режим отображения Markdown"
                >
                  {MARKDOWN_PREVIEW_MODES.map((item) => {
                    const Icon = item.icon;
                    const active = markdownMode === item.mode;
                    return (
                      <button
                        key={item.mode}
                        type="button"
                        title={item.label}
                        aria-label={item.label}
                        aria-pressed={active}
                        onClick={() =>
                          useEditorStore
                            .getState()
                            .updateSettings({ markdownPreviewMode: item.mode })
                        }
                        className={`rounded p-1 transition hover:bg-white/10 hover:text-white ${
                          active ? 'bg-blue-600/25 text-blue-300' : 'text-slate-400'
                        }`}
                      >
                        <Icon size={13} />
                      </button>
                    );
                  })}
                </span>
              )}
              {activeMeta && <span>{formatFileSize(activeMeta.size)}</span>}
              {activeMeta && <span>UTF-8</span>}
              <button
                type="button"
                title="Копировать полный путь"
                onClick={() => void copyFullPath()}
                className="rounded p-0.5 text-slate-500 transition hover:bg-white/10 hover:text-white"
              >
                {copied ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
              </button>
            </span>
          </>
        ) : (
          <span>Файл не открыт</span>
        )}
      </div>

      {/* Основная область: редактор + структура */}
      <div className="relative flex min-h-0 flex-1">
        <div className="relative flex min-w-0 flex-1 flex-col">
          {activeMeta?.truncated && (
            <div className="flex shrink-0 items-center gap-2 border-b border-amber-500/20 bg-amber-950/25 px-3 py-1.5 text-xs text-amber-300">
              <AlertTriangle size={13} className="shrink-0 text-amber-400" />
              Файл больше {formatFileSize(settings.largeFileThreshold)} — открыт только для чтения (показано начало файла).
            </div>
          )}
          {activeError && (
            <div className="flex shrink-0 items-center gap-2 border-b border-red-500/30 bg-red-950/30 px-3 py-1.5 text-xs text-red-300">
              <AlertTriangle size={13} className="shrink-0" />
              {activeError}
              <button
                type="button"
                onClick={() => {
                  if (projectId && projectPath && activeTab) {
                    useEditorStore.getState().setError(activeTab.uri, null);
                    void documentService.openFile(projectId, projectPath, activeTab.relativePath, { activate: true });
                  }
                }}
                className="ml-auto inline-flex items-center gap-1 rounded border border-red-400/30 px-1.5 py-0.5 text-[10px] hover:bg-red-500/10"
              >
                <RefreshCw size={11} /> Повторить
              </button>
            </div>
          )}

          <div className="relative min-h-0 flex-1">
            <div ref={splitRowRef} className="flex h-full min-h-0 min-w-0">
              <div
                className={`relative min-h-0 min-w-0 ${
                  !markdownEditorVisible
                    ? 'hidden'
                    : markdownSplitVisible
                      ? 'shrink-0'
                      : 'flex-1'
                }`}
                style={markdownSplitVisible ? { width: `${splitPercent}%` } : undefined}
              >
                <div
                  ref={containerRef}
                  className={`h-full w-full ${activeMeta?.binary || !activeTab ? 'invisible' : ''}`}
                />
              </div>
              {markdownSplitVisible && (
                <div
                  role="separator"
                  aria-orientation="vertical"
                  title="Перетащите, чтобы изменить ширину панелей"
                  onPointerDown={startSplitDrag}
                  className="w-1 shrink-0 cursor-col-resize bg-black/50 transition hover:bg-blue-500/70"
                />
              )}
              {markdownPreviewActive && (
                <div className="min-h-0 min-w-0 flex-1 overflow-hidden border-l border-black/40">
                  <MarkdownPreview content={markdownContent} />
                </div>
              )}
            </div>
            {!activeTab && (
              <div className="absolute inset-0 flex items-center justify-center p-6">
                <div className="max-w-md rounded-xl border border-slate-700/60 bg-[#2c2c3b] p-6 text-center">
                  <FileText size={28} className="mx-auto mb-2 text-slate-500" />
                  <div className="text-sm font-medium text-slate-200">
                    {openedFilePath ? 'Открытие файла…' : 'Редактор кода готов'}
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                    Выберите файл в дереве проекта слева или нажмите{' '}
                    <span className="font-mono text-slate-300">Ctrl+P</span> для быстрого перехода.
                    <br />
                    <span className="font-mono text-slate-300">Ctrl+T</span> — поиск символа по проекту,{' '}
                    <span className="font-mono text-slate-300">F1</span> — палитра команд.
                  </p>
                  {openedFilePath && activeLoading && (
                    <div className="mt-3 inline-flex items-center gap-2 text-xs text-slate-500">
                      <Loader2 size={13} className="animate-spin" /> Загрузка файла…
                    </div>
                  )}
                </div>
              </div>
            )}
            {activeTab && activeMeta?.binary && (
              <div className="absolute inset-0 flex items-center justify-center p-6">
                <div className="max-w-md rounded-xl border border-slate-700/60 bg-[#2c2c3b] p-6 text-center">
                  <FileText size={28} className="mx-auto mb-2 text-slate-500" />
                  <div className="text-sm font-medium text-slate-200">Бинарный файл</div>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                    Файл «{activeMeta.name}» размером {formatFileSize(activeMeta.size)} нельзя открыть в
                    текстовом редакторе — показана заглушка только для чтения.
                  </p>
                </div>
              </div>
            )}
            {quick && (
              <QuickOpen
                title={quick.title}
                placeholder={quick.placeholder}
                items={quick.items}
                loading={quick.loading}
                filterLocally={quick.filterLocally}
                emptyText={quick.emptyText}
                onClose={() => setQuick(null)}
                onQueryChange={
                  quick.mode === 'symbols'
                    ? (query: string) => {
                        window.setTimeout(() => void searchWorkspaceSymbols(query), 120);
                      }
                    : undefined
                }
              />
            )}
            {activeConflict && (
              <div className="absolute inset-x-0 top-3 z-40 mx-auto w-[min(620px,92%)] rounded-xl border border-amber-500/50 bg-[#2c2c3b] p-4 shadow-2xl">
                <div className="flex items-start gap-3">
                  <AlertTriangle size={20} className="mt-0.5 shrink-0 text-amber-400" />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-amber-200">Конфликт изменений файла</div>
                    <div className="mt-1 text-xs leading-relaxed text-slate-300">
                      {activeConflict.message}
                      <div className="mt-1 font-mono text-[11px] text-slate-400">
                        {activeConflict.relativePath}
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void conflictAction(activeConflict, 'reload')}
                        className="inline-flex items-center gap-1.5 rounded-md border border-slate-600 px-2.5 py-1.5 text-xs text-slate-200 transition hover:bg-white/10"
                      >
                        <RefreshCw size={12} />
                        {activeConflict.kind === 'deleted' ? 'Перечитать (очистить)' : 'Перечитать с диска'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void conflictAction(activeConflict, 'overwrite')}
                        className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500"
                      >
                        <Save size={12} />
                        {activeConflict.kind === 'deleted' ? 'Сохранить заново' : 'Перезаписать'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void conflictAction(activeConflict, 'close')}
                        className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs text-slate-400 transition hover:bg-white/5 hover:text-slate-200"
                      >
                        <X size={12} /> Закрыть вкладку
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {problemsPanelOpen && (
            <ProblemsPanel
              projectPath={projectPath}
              onReveal={(item) => void revealProblem(item)}
              onClose={() => setProblemsPanelOpen(false)}
            />
          )}
        </div>

        {outlineOpen && activeTab && !activeMeta?.binary && (
          <OutlinePanel
            symbols={outlineSymbols}
            activeLine={(cursor?.line ?? 1) - 1}
            loading={outlineLoading}
            onReveal={revealOutlineSymbol}
          />
        )}
      </div>

      {/* Статус-бар */}
      <div className="flex h-6 shrink-0 items-center gap-3 border-t border-black/40 bg-[#2c2c3b] px-2.5 text-[11px] text-slate-400">
        <span className="flex items-center gap-1.5">
          <span className={`h-1.5 w-1.5 rounded-full ${lspColor}`} title={`LSP: ${lspState}`} />
          <span className="text-slate-300">{languageDto?.name ?? activeLanguageId}</span>
        </span>
        <span className="truncate text-[10px] text-slate-500" title={serverStatusLabel}>
          {serverStatusLabel}
        </span>
        {cursor && (
          <span className="text-slate-500">
            Стр {cursor.line}, стлб {cursor.column}
            {multiCursor.count > 1 && (
              <span className="text-slate-400"> · курсоров: {multiCursor.count}</span>
            )}
          </span>
        )}
        {multiCursor.active && (
          <span
            className="text-blue-300"
            title="Двойное нажатие Ctrl включает режим мультикурсора"
          >
            Мультикурсор: клик — поставить курсор, ↑/↓ — клонировать, Esc — выйти
          </span>
        )}
        {activeTab && (
          <span
            className={`text-slate-500 ${
              gitChanges.length > 0 ? 'text-[#6ca4e8]' : ''
            }`}
            title="Изменения Git в файле. Ctrl+Shift+Alt+↑/↓ — переход между изменениями, наведение на маркер — превью"
          >
            Git: {gitChanges.length > 0 ? `${gitChanges.length} изм.` : 'нет изменений'}
          </span>
        )}
        {activeTab && (
          <span className="text-slate-500">
            Пробелов: {settings.tabSize}
            {settings.insertSpaces ? ' sp' : ' tab'}
          </span>
        )}
        {statusMessage && (
          <span className="flex items-center gap-1 text-blue-300">
            <Info size={11} />
            {statusMessage}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            title="Semantic highlighting"
            onClick={toggleSemanticHighlighting}
            className={`rounded px-1.5 py-0.5 text-[10px] transition hover:bg-white/10 ${
              settings.semanticHighlighting ? 'bg-blue-600/20 text-blue-200' : 'text-slate-500'
            }`}
          >
            semantic
          </button>
          <button
            type="button"
            title="Inlay hints"
            onClick={toggleInlayHints}
            disabled={!activeLanguageCapabilities.inlayHints}
            className={`rounded px-1.5 py-0.5 text-[10px] transition hover:bg-white/10 disabled:cursor-default disabled:opacity-40 ${
              settings.inlayHints && activeLanguageCapabilities.inlayHints
                ? 'bg-blue-600/20 text-blue-200'
                : 'text-slate-500'
            }`}
          >
            hints
          </button>
          <button
            type="button"
            title="Форматировать при сохранении"
            onClick={() =>
              useEditorStore.getState().updateSettings({ formatOnSave: !settings.formatOnSave })
            }
            className={`rounded px-1.5 py-0.5 text-[10px] transition hover:bg-white/10 ${
              settings.formatOnSave ? 'bg-blue-600/20 text-blue-200' : 'text-slate-500'
            }`}
          >
            format on save
          </button>
          <button
            type="button"
            title={`Перенос длинных строк для типа файла «${languageDto?.name ?? activeLanguageId}» без изменения файла (Alt+Z)`}
            onClick={toggleWordWrap}
            disabled={!activeTab}
            className={`rounded px-1.5 py-0.5 text-[10px] transition hover:bg-white/10 disabled:cursor-default disabled:opacity-40 ${
              activeWordWrap ? 'bg-blue-600/20 text-blue-200' : 'text-slate-500'
            }`}
          >
            wrap
          </button>
          <button
            type="button"
            title="Проблемы"
            onClick={() => toggleProblemsPanel()}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition hover:bg-white/10"
          >
            <span className="text-red-400">✕ {problemCounts.errors}</span>
            <span className="text-amber-400">△ {problemCounts.warnings}</span>
            {activeFileProblems > 0 && (
              <span className="text-slate-500">(файл: {activeFileProblems})</span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
