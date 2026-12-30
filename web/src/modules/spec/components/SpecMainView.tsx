import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  Code2,
  Columns2,
  ExternalLink,
  Eye,
  FileText,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import type { MarkdownPreviewMode } from '@/modules/editor/store';
import { MarkdownPreview } from '@/modules/editor/components/MarkdownPreview';
import { documentService } from '@/modules/editor/documents/documentService';
import { useProjectsStore } from '@/modules/projects/store';
import { useFileTreeStore } from '@/modules/projects/fileTreeStore';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { formatSpecPath } from '@/shared/specPaths';
import { useSpecStore } from '../store';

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
  const selectedPath = useSpecStore((state) => state.selectedPath);
  const content = useSpecStore((state) => state.content);
  const contentLoading = useSpecStore((state) => state.contentLoading);
  const contentError = useSpecStore((state) => state.contentError);
  const viewMode = useSpecStore((state) => state.viewMode);
  const setViewMode = useSpecStore((state) => state.setViewMode);
  const selectFile = useSpecStore((state) => state.selectFile);
  const [splitPercent, setSplitPercent] = useState(50);
  const splitRowRef = useRef<HTMLDivElement | null>(null);

  const activeFile =
    sections.flatMap((section) => section.files).find((file) => file.relativePath === selectedPath) ??
    null;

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
    if (loading || contentLoading) {
      return (
        <div
          data-spec-viewer="true"
          className="flex h-full items-center justify-center bg-[#1e1f22] p-6 text-sm text-slate-500"
        >
          <span className="inline-flex items-center gap-2">
            <Loader2 size={14} className="animate-spin" /> Загрузка…
          </span>
        </div>
      );
    }
    if (sections.length === 0) {
      return (
        <div
          data-spec-viewer="true"
          className="flex h-full items-center justify-center bg-[#1e1f22] p-6 text-sm text-slate-500"
        >
          Спецификация проекта не найдена — папка <span className="mx-1 font-mono">.spec</span> отсутствует или пуста.
        </div>
      );
    }
    return (
      <div
        data-spec-viewer="true"
        className="flex h-full items-center justify-center bg-[#1e1f22] p-6 text-sm text-slate-500"
      >
        Выберите файл в дереве спецификации слева, чтобы открыть его.
      </div>
    );
  }

  const previewNode = (
    <MarkdownPreview
      key={`${activeFile.relativePath}:${viewMode === 'split' ? 'split' : 'single'}`}
      content={content}
      variant="large"
    />
  );

  const sourceNode = (
    <div
      key={`source:${activeFile.relativePath}`}
      data-spec-preview-scroll={viewMode === 'editor' ? 'true' : undefined}
      className="h-full overflow-auto bg-[#1d1d26] px-8 py-6 font-mono text-xs leading-6 text-slate-200"
    >
      <pre className="whitespace-pre-wrap break-words">{content}</pre>
    </div>
  );

  return (
    <div data-spec-viewer="true" className="flex h-full min-h-0 min-w-0 flex-col bg-[#1e1f22]">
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
