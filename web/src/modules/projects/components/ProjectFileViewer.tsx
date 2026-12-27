import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronRight,
  Copy,
  FileText,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import { api } from '@/shared/api/client';
import type { ProjectFileContent } from '@/shared/types';
import { useProjectsStore } from '@/modules/projects/store';
import { useFileTreeStore } from '@/modules/projects/fileTreeStore';
import { formatFileSize, joinProjectPath } from '@/modules/projects/utils';
import { FileTypeIcon } from '@/modules/projects/components/FileTypeIcon';

export function ProjectFileViewer() {
  const { projects, activeProjectId } = useProjectsStore();
  const openedFilePath = useFileTreeStore((s) => s.openedFilePath);
  const closeFile = useFileTreeStore((s) => s.closeFile);

  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null;

  const [file, setFile] = useState<ProjectFileContent | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const requestIdRef = useRef(0);
  const copiedTimerRef = useRef<number | null>(null);

  const load = useCallback(
    async (silent = false) => {
      if (!activeProjectId || !openedFilePath) return;
      const requestId = ++requestIdRef.current;
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const data = await api<ProjectFileContent>(
          `/projects/${activeProjectId}/file?path=${encodeURIComponent(openedFilePath)}`,
        );
        if (requestId !== requestIdRef.current) return;
        setFile((previous) =>
          previous &&
          previous.path === data.path &&
          previous.mtimeMs === data.mtimeMs &&
          previous.size === data.size &&
          previous.content === data.content
            ? previous
            : data,
        );
        setError(null);
      } catch (loadError) {
        if (requestId !== requestIdRef.current) return;
        if (!silent) {
          setFile(null);
          setError(
            loadError instanceof Error
              ? loadError.message
              : 'Не удалось открыть файл',
          );
        }
      } finally {
        if (requestId === requestIdRef.current) setLoading(false);
      }
    },
    [activeProjectId, openedFilePath],
  );

  useEffect(() => {
    requestIdRef.current += 1;
    setFile(null);
    setError(null);
    setLoading(Boolean(activeProjectId && openedFilePath));
    setCopied(false);
    if (activeProjectId && openedFilePath) {
      void load();
    }
  }, [activeProjectId, openedFilePath, load]);

  useEffect(() => {
    if (!activeProjectId || !openedFilePath) return;
    const refreshSilently = () => {
      if (document.visibilityState !== 'visible') return;
      void load(true);
    };
    const intervalId = window.setInterval(refreshSilently, 4000);
    window.addEventListener('focus', refreshSilently);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', refreshSilently);
    };
  }, [activeProjectId, openedFilePath, load]);

  useEffect(
    () => () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    },
    [],
  );

  const lines = useMemo(() => {
    if (file?.content == null) return [];
    return file.content.replace(/\r\n?/g, '\n').split('\n');
  }, [file?.content]);

  if (!openedFilePath) return null;

  const displayName = openedFilePath.split('/').pop() || openedFilePath;
  const segments = openedFilePath.split('/').filter(Boolean);
  const gutterWidth = Math.max(40, String(Math.max(lines.length, 1)).length * 8 + 18);

  const copyFullPath = async () => {
    if (!activeProject) return;
    try {
      await navigator.clipboard.writeText(
        joinProjectPath(activeProject.path, openedFilePath),
      );
      setCopied(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copiedTimerRef.current = null;
      }, 1500);
    } catch {
      // буфер обмена может быть недоступен
    }
  };

  return (
    <div className="flex h-full min-w-0 flex-col bg-[#1e1f22]">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-black/40 bg-[#2b2d30] pl-3 pr-2">
        <FileTypeIcon name={displayName} type="file" size={16} className="shrink-0" />
        <div
          className="flex min-w-0 flex-1 items-center gap-0.5 text-xs text-slate-400"
          title={activeProject ? joinProjectPath(activeProject.path, openedFilePath) : openedFilePath}
        >
          {activeProject && (
            <span className="max-w-[120px] shrink-0 truncate text-slate-400">
              {activeProject.name}
            </span>
          )}
          {segments.map((segment, index) => (
            <span
              key={`${segment}-${index}`}
              className="flex min-w-0 items-center gap-0.5"
            >
              <ChevronRight size={12} className="shrink-0 text-slate-600" />
              <span
                className={`max-w-[180px] truncate ${
                  index === segments.length - 1 ? 'text-slate-100' : ''
                }`}
              >
                {segment}
              </span>
            </span>
          ))}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {file && (
            <span className="mr-1 hidden text-[11px] text-slate-500 sm:inline">
              {formatFileSize(file.size)}
            </span>
          )}
          <button
            type="button"
            title="Копировать полный путь"
            aria-label="Копировать полный путь"
            onClick={() => void copyFullPath()}
            className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            {copied ? (
              <Check size={14} className="text-emerald-400" />
            ) : (
              <Copy size={14} />
            )}
          </button>
          <button
            type="button"
            title="Обновить содержимое файла"
            aria-label="Обновить содержимое файла"
            onClick={() => void load()}
            className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <RefreshCw size={14} className={loading && file ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            title="Закрыть файл"
            aria-label="Закрыть файл"
            onClick={() => closeFile()}
            className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {error ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <div className="max-w-md rounded-xl border border-red-500/30 bg-red-950/20 p-5 text-center">
            <AlertCircle size={24} className="mx-auto mb-2 text-red-400" />
            <div className="break-words text-sm text-red-200">{error}</div>
            <button
              type="button"
              onClick={() => void load()}
              className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-red-600/80 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-red-500"
            >
              <RefreshCw size={13} />
              Повторить
            </button>
          </div>
        </div>
      ) : !file ? (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-slate-500">
          <Loader2 size={16} className="animate-spin" />
          Загрузка файла…
        </div>
      ) : file.binary ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <div className="max-w-md rounded-xl border border-slate-700/70 bg-[#2b2d30] p-5 text-center">
            <FileText size={26} className="mx-auto mb-2 text-slate-500" />
            <div className="text-sm font-medium text-slate-200">Бинарный файл</div>
            <div className="mt-1 text-xs leading-relaxed text-slate-400">
              Файл «{file.name}» размером {formatFileSize(file.size)} нельзя показать как
              текст.
            </div>
          </div>
        </div>
      ) : (
        <>
          {file.truncated && (
            <div className="flex shrink-0 items-center gap-2 border-b border-amber-500/20 bg-amber-950/25 px-3 py-1.5 text-xs text-amber-300">
              <AlertCircle size={13} className="shrink-0 text-amber-400" />
              Файл больше 1 МБ — показано только начало файла.
            </div>
          )}
          <div
            className="min-h-0 flex-1 overflow-auto bg-[#1e1f22] font-mono text-[12.5px] leading-5 text-slate-300"
            style={{ tabSize: 2 }}
          >
            {lines.map((line, index) => (
              <div key={index} className="flex min-w-max">
                <span
                  className="sticky left-0 z-[1] shrink-0 select-none border-r border-[#2b2d30] bg-[#1e1f22] pr-2 text-right text-[11px] text-slate-600"
                  style={{ width: gutterWidth }}
                >
                  {index + 1}
                </span>
                <span className="whitespace-pre pl-3 pr-8">
                  {line === '' ? '\u00A0' : line}
                </span>
              </div>
            ))}
          </div>
        </>
      )}

      {file && (
        <div className="flex h-6 shrink-0 items-center justify-end gap-3 border-t border-black/40 bg-[#2b2d30] px-3 text-[11px] text-slate-500">
          {!file.binary && <span>Строк: {lines.length}</span>}
          <span>{formatFileSize(file.size)}</span>
          {!file.binary && <span>UTF-8</span>}
        </div>
      )}
    </div>
  );
}
