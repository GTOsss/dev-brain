import { Folder, FolderOpen, RefreshCw, X } from 'lucide-react';
import { useProjectsStore } from '@/modules/projects/store';

export function ProjectExplorer() {
  const {
    projects,
    activeProjectId,
    loading,
    error,
    load,
    removeProject,
    setActiveProject,
  } = useProjectsStore();

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center justify-between px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
        <span>Проект</span>
        <button
          type="button"
          title="Обновить список проектов"
          onClick={() => void load()}
          className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      {error && <div className="shrink-0 px-3 pb-2 text-xs text-red-400">{error}</div>}

      <div className="min-h-0 flex-1 overflow-y-auto py-1.5">
        {projects.length === 0 ? (
          <div className="px-3 py-2 text-xs leading-relaxed text-slate-400">
            Проекты ещё не открыты. Откройте папку проекта на стартовом экране.
          </div>
        ) : (
          <ul className="flex flex-col">
            {projects.map((project) => {
              const active = project.id === activeProjectId;
              return (
                <li key={project.id} className="group relative">
                  <button
                    type="button"
                    onClick={() => setActiveProject(project.id)}
                    title={project.path}
                    className={`flex w-full items-center gap-2 px-3 py-1.5 pr-8 text-left text-sm transition ${
                      active
                        ? 'bg-blue-600/25 text-white'
                        : 'text-slate-300 hover:bg-white/5 hover:text-white'
                    }`}
                  >
                    {active ? (
                      <FolderOpen size={15} className="shrink-0 text-blue-400" />
                    ) : (
                      <Folder size={15} className="shrink-0 text-slate-400" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{project.name}</span>
                      <span className="block truncate text-[10px] text-slate-500" title={project.path}>
                        {project.path}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    title="Убрать проект из списка"
                    onClick={() => void removeProject(project.id)}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-500 opacity-0 transition hover:bg-white/10 hover:text-red-400 group-hover:opacity-100"
                  >
                    <X size={13} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {activeProject && (
        <div className="shrink-0 border-t border-black/30 px-3 py-2.5">
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Файлы
          </div>
          <div className="text-xs leading-relaxed text-slate-500">
            Проводник файлов проекта будет добавлен следующим этапом.
          </div>
        </div>
      )}
    </div>
  );
}
