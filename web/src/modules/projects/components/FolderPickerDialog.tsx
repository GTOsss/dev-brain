import { useCallback, useEffect, useState } from 'react';
import { ArrowUp, Folder, FolderOpen, HardDrive, Loader2, X } from 'lucide-react';
import { api } from '@/shared/api/client';

interface FolderBrowseEntry {
  name: string;
  path: string;
}

interface FolderBrowseResponse {
  path: string | null;
  parent: string | null;
  roots: string[];
  entries: FolderBrowseEntry[];
}

interface FolderPickerDialogProps {
  initialPath?: string | null;
  onClose: () => void;
  onSelect: (path: string) => void;
}

/**
 * Встроенный в WebUI выбор папки проекта: просматривает файловую систему
 * через API сервера, не открывая нативные диалоги ОС.
 */
export function FolderPickerDialog({ initialPath, onClose, onSelect }: FolderPickerDialogProps) {
  const [data, setData] = useState<FolderBrowseResponse | null>(null);
  const [address, setAddress] = useState(initialPath ?? '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (targetPath?: string) => {
    setLoading(true);
    setError(null);
    try {
      const query = targetPath ? `?path=${encodeURIComponent(targetPath)}` : '';
      const result = await api<FolderBrowseResponse>(`/projects/browse${query}`);
      setData(result);
      setAddress(result.path ?? '');
    } catch (loadError) {
      setError(
        loadError instanceof Error ? loadError.message : 'Не удалось открыть папку',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(initialPath ?? undefined);
  }, [initialPath, load]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const currentPath = data?.path ?? null;
  const parent = data?.parent ?? null;
  const roots = data?.roots ?? [];
  const entries = data?.entries ?? [];

  const goUp = () => {
    if (currentPath === null) return;
    void load(parent ?? undefined);
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center bg-black/35 pt-28"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex w-[min(560px,92vw)] flex-col rounded-xl border border-slate-700 bg-[#2b2d30] p-4 shadow-2xl">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-medium text-slate-100">
            <FolderOpen size={15} className="text-blue-400" />
            Выбор папки проекта
          </div>
          <button
            type="button"
            title="Закрыть"
            aria-label="Закрыть"
            onClick={onClose}
            className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <X size={14} />
          </button>
        </div>

        <div className="mb-2 flex items-center gap-1.5">
          <button
            type="button"
            title="На уровень выше"
            aria-label="На уровень выше"
            disabled={currentPath === null || loading}
            onClick={goUp}
            className="rounded-md border border-slate-600 p-1.5 text-slate-300 transition hover:bg-white/5 hover:text-white disabled:cursor-default disabled:opacity-40"
          >
            <ArrowUp size={14} />
          </button>
          <input
            value={address}
            disabled={loading}
            onChange={(event) => {
              setAddress(event.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void load(address.trim() || undefined);
              }
            }}
            placeholder="Путь к папке, например C:\projects"
            className="min-w-0 flex-1 rounded-md border border-slate-600 bg-[#1e1f22] px-2.5 py-1.5 font-mono text-xs text-slate-100 outline-none placeholder:text-slate-600 focus:border-blue-500"
          />
        </div>

        {error && (
          <div className="mb-2 rounded border border-red-500/30 bg-red-950/30 px-2 py-1.5 text-[11px] text-red-300">
            {error}
          </div>
        )}

        <div className="h-[320px] overflow-y-auto rounded-md border border-slate-700/70 bg-[#1e1f22] py-1">
          {loading && (
            <div className="flex h-full items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 size={14} className="animate-spin" />
              Загрузка…
            </div>
          )}

          {!loading && currentPath === null && (
            <>
              {roots.length === 0 && (
                <div className="px-3 py-2 text-xs text-slate-500">Диски не найдены</div>
              )}
              {roots.map((root) => (
                <button
                  key={root}
                  type="button"
                  onClick={() => void load(root)}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-300 transition hover:bg-white/5 hover:text-white"
                >
                  <HardDrive size={14} className="shrink-0 text-slate-500" />
                  <span className="truncate">{root}</span>
                </button>
              ))}
            </>
          )}

          {!loading && currentPath !== null && entries.length === 0 && (
            <div className="px-3 py-2 text-xs text-slate-500">Вложенных папок нет</div>
          )}

          {!loading &&
            currentPath !== null &&
            entries.map((entry) => (
              <button
                key={entry.path}
                type="button"
                onClick={() => void load(entry.path)}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-300 transition hover:bg-white/5 hover:text-white"
              >
                <Folder size={14} className="shrink-0 text-slate-500" />
                <span className="truncate">{entry.name}</span>
              </button>
            ))}
        </div>

        <div className="mt-3 flex items-center justify-between gap-2">
          <div className="min-w-0 truncate font-mono text-[11px] text-slate-500" title={currentPath ?? undefined}>
            {currentPath ?? 'Выберите диск'}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-3 py-1.5 text-xs text-slate-400 transition hover:bg-white/5 hover:text-slate-200"
            >
              Отмена
            </button>
            <button
              type="button"
              disabled={currentPath === null || loading}
              onClick={() => {
                if (currentPath !== null) onSelect(currentPath);
              }}
              className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500 disabled:cursor-default disabled:opacity-50"
            >
              Выбрать папку
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
