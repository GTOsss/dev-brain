import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import {
  AlertTriangle,
  Code2,
  Columns2,
  ExternalLink,
  Eye,
  FileText,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import type { MarkdownPreviewMode } from '@/modules/editor/store';
import { useEditorStore } from '@/modules/editor/store';
import { MarkdownPreview } from '@/modules/editor/components/MarkdownPreview';
import { documentService } from '@/modules/editor/documents/documentService';
import { editorModelService } from '@/modules/editor/monaco/modelService';
import { useGitDecorations } from '@/modules/editor/git/useGitDecorations';
import { useProjectsStore } from '@/modules/projects/store';
import { useFileTreeStore } from '@/modules/projects/fileTreeStore';
import { buildGitTreeLookup, resolvePathGitStatus } from '@/modules/projects/gitTree';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { formatSpecPath } from '@/shared/specPaths';
import { useSpecStore } from '../store';
import { SpecSourceEditor } from './SpecSourceEditor';

const VIEW_MODES: Array<{ mode: MarkdownPreviewMode; label: string; icon: typeof Code2 }> = [
  { mode: 'editor', label: 'Исходник', icon: Code2 },
  { mode: 'split', label: 'Оба', icon: Columns2 },
  { mode: 'preview', label: 'Превью', icon: Eye },
];

export function SpecMainView() {
  const activeProject = useProjectsStore(
    (state) => state.projects.find((project) => project.id === state.activeProjectId) ?? null,
  );
  const sections = useSpecStore((state) => state.sections);
  const loading = useSpecStore((state) => state.loading);
  const openFiles = useSpecStore((state) => state.openFiles);
  const selectedPath = useSpecStore((state) => state.selectedPath);
  const content = useSpecStore((state) => state.content);
  const contentLoading = useSpecStore((state) => state.contentLoading);
  const contentError = useSpecStore((state) => state.contentError);
  const viewMode = useSpecStore((state) => state.viewMode);
  const setViewMode = useSpecStore((state) => state.setViewMode);
  const selectFile = useSpecStore((state) => state.selectFile);
  const closeFile = useSpecStore((state) => state.closeFile);
  const editorFocusRequestId = useSpecStore((state) => state.editorFocusRequestId);
  const consumeEditorFocusRequest = useSpecStore(
    (state) => state.consumeEditorFocusRequest,
  );
  const [splitPercent, setSplitPercent] = useState(50);
  const [modelUri, setModelUri] = useState<string | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  const [liveContent, setLiveContent] = useState(content);
  const splitRowRef = useRef<HTMLDivElement | null>(null);
  const viewerRef = useRef<HTMLDivElement | null>(null);

  const activeFile =
    sections.flatMap((section) => section.files).find((file) => file.relativePath === selectedPath) ??
    null;
  const specFilesByPath = useMemo(
    () => new Map(sections.flatMap((section) => section.files).map((file) => [file.relativePath, file])),
    [sections],
  );
  const openFilesBar =
    openFiles.length > 0 ? (
      <div
        data-spec-open-files="true"
        role="tablist"
        aria-label="Открытые файлы спецификации"
        className="flex h-9 shrink-0 items-stretch overflow-x-auto border-b border-black/40 bg-[#2c2c3b]"
      >
        {openFiles.map((relativePath) => {
          const file = specFilesByPath.get(relativePath) ?? null;
          const title = file?.title || formatSpecPath(relativePath);
          const active = relativePath === selectedPath;
          return (
            <div
              key={relativePath}
              role="tab"
              aria-selected={active}
              data-spec-open-file={relativePath}
              data-spec-open-file-active={active ? 'true' : 'false'}
              title={relativePath}
              onClick={() => {
                if (!active) void selectFile(relativePath);
              }}
              onAuxClick={(event) => {
                if (event.button === 1) void closeFile(relativePath);
              }}
              className={`group flex min-w-[120px] max-w-[240px] shrink-0 cursor-pointer items-center gap-1.5 border-r border-black/30 px-2.5 text-xs transition ${
                active
                  ? 'bg-[#343445] text-[#d0d0d9]'
                  : 'bg-[#2c2c3b] text-slate-400 hover:bg-[#3a384d] hover:text-[#d0d0d9]'
              }`}
            >
              <FileText
                size={13}
                className={`shrink-0 ${active ? 'text-blue-400' : 'text-slate-500'}`}
              />
              <span className="min-w-0 flex-1 truncate">{title}</span>
              <button
                type="button"
                data-spec-open-file-close={relativePath}
                title="Закрыть файл спецификации (Ctrl+F4)"
                aria-label={`Закрыть ${title}`}
                onClick={(event) => {
                  event.stopPropagation();
                  void closeFile(relativePath);
                }}
                className="rounded p-0.5 text-slate-500 opacity-70 transition hover:bg-white/10 hover:text-white group-hover:opacity-100"
              >
                <X size={12} />
              </button>
            </div>
          );
        })}
      </div>
    ) : null;

  // Git-изменения считаются для открытой модели (в том числе в режиме «Превью»),
  // чтобы счётчик в шапке и декорации исходника были готовы при переключении режима.
  const modelMeta = modelUri ? editorModelService.getMeta(modelUri) : undefined;
  const modelRelativePath = modelMeta?.relativePath ?? null;
  const gitEntries = useFileTreeStore((state) => state.gitEntries);
  const modelIgnored = useMemo(() => {
    if (!modelRelativePath) return false;
    const lookup = buildGitTreeLookup(gitEntries);
    return resolvePathGitStatus(modelRelativePath, lookup, 'file') === 'ignored';
  }, [gitEntries, modelRelativePath]);
  const { blocks: gitChanges, navigateChange: navigateGitChange } = useGitDecorations({
    projectId: modelMeta?.projectId ?? activeProject?.id ?? null,
    uri: modelUri,
    relativePath: modelRelativePath,
    ignored: modelIgnored,
  });

  const editorError = useEditorStore((state) =>
    modelUri ? (state.errors[modelUri] ?? null) : null,
  );
  const editorConflict = useEditorStore((state) =>
    modelUri ? (state.conflicts[modelUri] ?? null) : null,
  );

  // Открываем модель редактора для выбранного файла спецификации: правка исходника
  // идёт через общий documentService (автосохранение, черновики, конфликты), но без
  // добавления вкладки в общую область редактора.
  useEffect(() => {
    setModelUri(null);
    setModelError(null);
    setLiveContent('');
    if (!activeProject || !activeFile) {
      return;
    }
    let cancelled = false;
    const relativePath = `.spec/${activeFile.relativePath}`;
    void documentService
      .openFile(activeProject.id, activeProject.path, relativePath, {
        activate: false,
        quiet: true,
        addTab: false,
      })
      .then((uri) => {
        if (cancelled) return;
        if (!uri) {
          setModelError('Не удалось открыть файл спецификации для редактирования');
          return;
        }
        const model = editorModelService.getModel(uri);
        setModelUri(uri);
        setLiveContent(model ? model.getValue() : '');
      });
    return () => {
      cancelled = true;
    };
  }, [activeProject?.id, activeProject?.path, activeFile?.relativePath]);

  useEffect(() => {
    if (!modelUri) return;
    const model = editorModelService.getModel(modelUri);
    if (model) setLiveContent(model.getValue());
    const off = editorModelService.onDidChangeContent((event) => {
      if (event.uri === modelUri) setLiveContent(event.model.getValue());
    });
    return off;
  }, [modelUri]);

  // F5/повторное чтение из стора обновляют и модель, если в ней нет несохранённых правок.
  useEffect(() => {
    if (!modelUri || contentLoading || contentError) return;
    const model = editorModelService.getModel(modelUri);
    if (!model) return;
    if (editorModelService.isDirty(modelUri)) return;
    if (model.getValue() !== content) {
      editorModelService.replaceContentPreservingUndo(modelUri, content, true);
      setLiveContent(content);
    }
  }, [content, contentLoading, contentError, modelUri]);

  // Запрос фокуса из дерева (Enter/Esc в TasksPanel): в режимах с исходником
  // фокус забирает SpecSourceEditor после монтирования модели, а в превью
  // (или при ошибке загрузки исходника) — сама область просмотра.
  useEffect(() => {
    if (editorFocusRequestId === null) return;
    if (!activeFile) {
      consumeEditorFocusRequest(editorFocusRequestId);
      return;
    }
    if (viewMode !== 'preview' && !modelError) return;
    viewerRef.current?.focus({ preventScroll: true });
    consumeEditorFocusRequest(editorFocusRequestId);
  }, [
    editorFocusRequestId,
    activeFile,
    viewMode,
    modelUri,
    modelError,
    consumeEditorFocusRequest,
  ]);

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

  const openInEditor = () => {
    if (!activeProject || !activeFile) return;
    const projectRelativePath = `.spec/${activeFile.relativePath}`;
    useFileTreeStore.getState().openFile(projectRelativePath);
    void documentService.openFile(activeProject.id, activeProject.path, projectRelativePath, {
      activate: true,
    });
    useWorkspaceStore.getState().setPanel('explorer');
  };

  if (!activeFile) {
    const emptyState = (contentNode: ReactNode) => (
      <div
        ref={viewerRef}
        data-spec-viewer="true"
        tabIndex={-1}
        className="flex h-full min-h-0 min-w-0 flex-col bg-[#1e1f22] outline-none"
      >
        {openFilesBar}
        <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-slate-500">
          {contentNode}
        </div>
      </div>
    );
    if (loading || contentLoading) {
      return emptyState(
        <span className="inline-flex items-center gap-2">
          <Loader2 size={14} className="animate-spin" /> Загрузка…
        </span>,
      );
    }
    if (sections.length === 0) {
      return emptyState(
        <>
          Спецификация проекта не найдена — папка <span className="mx-1 font-mono">.spec</span> отсутствует или пуста.
        </>,
      );
    }
    return emptyState('Выберите файл в дереве спецификации слева, чтобы открыть его.');
  }

  const displayContent = modelUri ? liveContent : content;

  const previewNode = (
    <MarkdownPreview
      key={`${activeFile.relativePath}:${viewMode === 'split' ? 'split' : 'single'}`}
      content={displayContent}
      variant="large"
    />
  );

  const sourceNode = modelUri ? (
    <div
      key={`source:${activeFile.relativePath}`}
      data-spec-source-pane="true"
      className="h-full min-h-0 overflow-hidden bg-[#1d1d26]"
    >
      <SpecSourceEditor
        uri={modelUri}
        focusRequestId={editorFocusRequestId}
        navigateGitChange={navigateGitChange}
      />
    </div>
  ) : (
    <div
      key={`source-loading:${activeFile.relativePath}`}
      data-spec-preview-scroll={viewMode === 'editor' ? 'true' : undefined}
      className="flex h-full items-center justify-center gap-2 bg-[#1d1d26] px-6 text-xs text-slate-500"
    >
      {modelError ? (
        modelError
      ) : (
        <>
          <Loader2 size={14} className="animate-spin" /> Загрузка исходника…
        </>
      )}
    </div>
  );

  const conflictMessage = editorConflict?.message ?? editorError;

  return (
    <div
      ref={viewerRef}
      data-spec-viewer="true"
      tabIndex={-1}
      className="flex h-full min-h-0 min-w-0 flex-col bg-[#1e1f22] outline-none"
    >
      {openFilesBar}
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-black/40 bg-[#2b2d30] px-4 py-1.5">
        <FileText size={15} className="shrink-0 text-blue-400" />
        <span className="min-w-0 truncate text-sm font-medium text-slate-100">
          {activeFile.title}
        </span>
        <span
          title={activeFile.relativePath}
          className="min-w-0 flex-1 truncate font-mono text-[10px] text-slate-500"
        >
          {formatSpecPath(activeFile.relativePath)}
        </span>
        {modelUri && !contentLoading && !contentError && (
          <span
            className={`shrink-0 text-[10px] ${
              gitChanges.length > 0 ? 'text-[#6ca4e8]' : 'text-slate-500'
            }`}
            title="Изменения Git в файле. В исходнике: Ctrl+Shift+Alt+↑/↓ — переход между изменениями, Ctrl+Alt+Z — откатить изменения файла, наведение на маркер — превью"
          >
            Git: {gitChanges.length > 0 ? `${gitChanges.length} изм.` : 'нет изменений'}
          </span>
        )}
        <div
          data-spec-viewer-mode={viewMode}
          className="flex shrink-0 items-center overflow-hidden rounded-md border border-slate-700 bg-[#1e1f22]"
        >
          {VIEW_MODES.map((item) => {
            const Icon = item.icon;
            const active = viewMode === item.mode;
            return (
              <button
                key={item.mode}
                type="button"
                title={item.label}
                aria-label={item.label}
                aria-pressed={active}
                onClick={() => setViewMode(item.mode)}
                className={`flex items-center gap-1 px-2 py-1 text-xs transition ${
                  active
                    ? 'bg-blue-600/25 text-blue-300'
                    : 'text-slate-400 hover:bg-white/5 hover:text-slate-200'
                }`}
              >
                <Icon size={13} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          title="Открыть файл спецификации в редакторе для правки"
          onClick={openInEditor}
          className="flex shrink-0 items-center gap-1.5 rounded-md border border-slate-700 px-2 py-1 text-xs text-slate-300 transition hover:border-blue-500/60 hover:bg-blue-600/20 hover:text-white"
        >
          <ExternalLink size={12} />
          Открыть в редакторе
        </button>
      </div>

      {conflictMessage && (
        <div className="flex shrink-0 items-center gap-2 border-b border-amber-500/30 bg-amber-950/25 px-4 py-1.5 text-xs text-amber-200">
          <AlertTriangle size={13} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{conflictMessage}</span>
          {editorConflict && modelUri && activeProject && (
            <>
              <button
                type="button"
                onClick={() => {
                  void documentService.resolveConflictReload(activeProject.id, modelUri);
                }}
                className="shrink-0 rounded border border-amber-400/30 px-1.5 py-0.5 text-[10px] hover:bg-amber-500/10"
              >
                Перечитать
              </button>
              <button
                type="button"
                onClick={() => {
                  void documentService.overwriteConflict(activeProject.id, modelUri);
                }}
                className="shrink-0 rounded border border-amber-400/30 px-1.5 py-0.5 text-[10px] hover:bg-amber-500/10"
              >
                Перезаписать
              </button>
            </>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-hidden">
        {contentLoading ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 size={14} className="animate-spin" />
            Загрузка файла спецификации…
          </div>
        ) : contentError ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <div className="text-sm text-red-300">{contentError}</div>
            <button
              type="button"
              onClick={() => void selectFile(activeFile.relativePath)}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 px-2.5 py-1 text-xs text-slate-300 transition hover:bg-white/5"
            >
              <RefreshCw size={12} /> Повторить
            </button>
          </div>
        ) : viewMode === 'preview' ? (
          previewNode
        ) : viewMode === 'editor' ? (
          sourceNode
        ) : (
          <div ref={splitRowRef} className="flex h-full min-h-0 min-w-0">
            <div
              className="min-h-0 min-w-0 shrink-0 overflow-hidden border-r border-black/40"
              style={{ width: `${splitPercent}%` }}
            >
              {sourceNode}
            </div>
            <div
              role="separator"
              aria-orientation="vertical"
              title="Перетащите, чтобы изменить ширину панелей"
              onPointerDown={startSplitDrag}
              className="w-1 shrink-0 cursor-col-resize bg-black/50 transition hover:bg-blue-500/70"
            />
            <div className="min-h-0 min-w-0 flex-1 overflow-hidden">{previewNode}</div>
          </div>
        )}
      </div>
    </div>
  );
}
