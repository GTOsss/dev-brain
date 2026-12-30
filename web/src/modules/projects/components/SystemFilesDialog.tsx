import { useEffect } from 'react';
import { AlertTriangle, FolderTree, Loader2, X } from 'lucide-react';
import { useProjectsStore } from '@/modules/projects/store';

/**
 * Диалог при открытии проекта, в котором уже есть системные директории/файлы
 * dev-brain: пользователь выбирает — досоздать отсутствующее или перезаписать.
 */
export function SystemFilesDialog() {
  const prompt = useProjectsStore((s) => s.systemFilesPrompt);
  const loading = useProjectsStore((s) => s.loading);
  const error = useProjectsStore((s) => s.error);
  const resolvePrompt = useProjectsStore((s) => s.resolveSystemFilesPrompt);
  const cancelPrompt = useProjectsStore((s) => s.cancelSystemFilesPrompt);

  useEffect(() => {
    if (!prompt) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !loading) {
        event.preventDefault();
        event.stopPropagation();
        cancelPrompt();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [prompt, loading, cancelPrompt]);

  if (!prompt) return null;

  return (
    <div
      className="fixed inset-0 z-[140] flex items-start justify-center bg-black/45 pt-24"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !loading) cancelPrompt();
      }}
    >
      <div className="flex w-[min(600px,92vw)] flex-col rounded-xl border border-slate-700 bg-[#2b2d30] p-4 shadow-2xl">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-medium text-slate-100">
            <AlertTriangle size={15} className="text-amber-400" />
            Системные директории и файлы проекта
          </div>
          <button
            type="button"
            title="Закрыть"
            aria-label="Закрыть"
            disabled={loading}
            onClick={cancelPrompt}
            className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white disabled:cursor-default disabled:opacity-40"
          >
            <X size={14} />
          </button>
        </div>

        <p className="mb-2 text-xs leading-relaxed text-slate-300">
          В папке проекта уже есть системные элементы dev-brain. Выберите, что сделать:
          досоздать только отсутствующие или перезаписать системные файлы стартовыми
          шаблонами.
        </p>
        <div
          className="mb-3 truncate font-mono text-[11px] text-slate-500"
          title={prompt.projectPath}
        >
          {prompt.projectPath}
        </div>

        <div className="mb-3 rounded-md border border-slate-700/70 bg-[#1e1f22] px-3 py-2">
          <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-slate-400">
            <FolderTree size={12} />
            Уже существует
          </div>
          <ul className="max-h-36 overflow-y-auto font-mono text-[11px] text-slate-300">
            {prompt.existing.map((entry) => (
              <li key={entry} className="truncate">
                {entry}
              </li>
            ))}
          </ul>
          {prompt.missing.length > 0 && (
            <div className="mt-2 border-t border-slate-700/60 pt-2 text-[11px] text-slate-500">
              Будет досоздано отсутствующих элементов: {prompt.missing.length}
            </div>
          )}
        </div>

        {error && (
          <div className="mb-3 rounded border border-red-500/30 bg-red-950/30 px-2 py-1.5 text-[11px] text-red-300">
            {error}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={cancelPrompt}
            className="rounded-md px-3 py-1.5 text-xs text-slate-400 transition hover:bg-white/5 hover:text-slate-200 disabled:cursor-default disabled:opacity-40"
          >
            Отмена
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void resolvePrompt('overwrite')}
            className="rounded-md border border-amber-500/50 bg-amber-950/30 px-3 py-1.5 text-xs font-medium text-amber-200 transition hover:bg-amber-950/60 disabled:cursor-default disabled:opacity-50"
          >
            Перезаписать
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void resolvePrompt('create-missing')}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500 disabled:cursor-default disabled:opacity-50"
          >
            {loading && <Loader2 size={12} className="animate-spin" />}
            Создать отсутствующие
          </button>
        </div>
      </div>
    </div>
  );
}
