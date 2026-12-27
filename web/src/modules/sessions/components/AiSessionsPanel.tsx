import { Loader2, MessageSquare, Plus, Trash2 } from 'lucide-react';
import { useProjectsStore } from '@/modules/projects';
import { useSessionsStore } from '@/modules/sessions/store';

export function AiSessionsPanel() {
  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const { sessions, activeSessionId, pending, loading, error, create, remove, select } =
    useSessionsStore();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center justify-between px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
        <span>AI-сессии</span>
        <button
          type="button"
          title="Новая AI-сессия (Ctrl+Alt+N)"
          disabled={!activeProjectId || loading}
          onClick={() => activeProjectId && void create(activeProjectId)}
          className="rounded p-1 text-slate-300 transition hover:bg-white/10 hover:text-white disabled:cursor-default disabled:opacity-40"
        >
          <Plus size={15} />
        </button>
      </div>

      {error && <div className="shrink-0 px-3 pb-2 text-xs text-red-400">{error}</div>}

      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {!activeProjectId ? (
          <div className="px-3 py-2 text-xs leading-relaxed text-slate-400">
            Сначала откройте проект в панели «Проект» (Alt+1).
          </div>
        ) : loading ? (
          <div className="px-3 py-2 text-xs text-slate-400">Загрузка сессий…</div>
        ) : sessions.length === 0 ? (
          <div className="px-3 py-2 text-xs leading-relaxed text-slate-400">
            У этого проекта ещё нет AI-сессий. Нажмите «+», чтобы создать первую.
          </div>
        ) : (
          <ul className="flex flex-col">
            {sessions.map((session) => {
              const active = session.id === activeSessionId;
              return (
                <li key={session.id} className="group relative">
                  <button
                    type="button"
                    onClick={() => void select(session.id)}
                    title={session.title}
                    className={`flex w-full items-center gap-2 px-3 py-1.5 pr-8 text-left text-sm transition ${
                      active
                        ? 'bg-blue-600/25 text-white'
                        : 'text-slate-300 hover:bg-white/5 hover:text-white'
                    }`}
                  >
                    {active && pending ? (
                      <Loader2 size={14} className="shrink-0 animate-spin text-blue-400" />
                    ) : (
                      <MessageSquare
                        size={14}
                        className={`shrink-0 ${active ? 'text-blue-400' : 'text-slate-500'}`}
                      />
                    )}
                    <span className="min-w-0 flex-1 truncate">{session.title}</span>
                  </button>
                  <button
                    type="button"
                    title="Удалить сессию"
                    onClick={() => void remove(session.id)}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-500 opacity-0 transition hover:bg-white/10 hover:text-red-400 group-hover:opacity-100"
                  >
                    <Trash2 size={13} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="shrink-0 border-t border-black/30 px-3 py-2 text-[11px] leading-relaxed text-slate-500">
        Сессии запускаются через OpenCode harness в корне открытого проекта.
      </div>
    </div>
  );
}
