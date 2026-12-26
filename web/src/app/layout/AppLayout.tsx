import { useEffect } from 'react';
import { Outlet, useNavigate } from 'react-router-dom';
import { FolderTree, LogOut, Settings, Sparkles } from 'lucide-react';
import { useAuthStore } from '@/modules/auth';
import { ProjectExplorer, useProjectsStore } from '@/modules/projects';
import { AiSessionsPanel, useSessionsStore } from '@/modules/sessions';
import { useWorkspaceStore } from '@/modules/workspace';

export function AppLayout() {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const navigate = useNavigate();

  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const sessionsCount = useSessionsStore((s) => s.sessions.length);
  const { activePanel, sidebarVisible, togglePanel } = useWorkspaceStore();

  useEffect(() => {
    if (activeProjectId) {
      void useSessionsStore.getState().load(activeProjectId);
    } else {
      useSessionsStore.getState().reset();
    }
  }, [activeProjectId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.code === 'Digit1') {
        event.preventDefault();
        useWorkspaceStore.getState().togglePanel('explorer');
      } else if (event.code === 'Digit2') {
        event.preventDefault();
        useWorkspaceStore.getState().togglePanel('ai');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const panelButtonClass = (active: boolean) =>
    `relative flex h-11 w-11 items-center justify-center rounded-lg transition ${
      active
        ? 'bg-white/10 text-white'
        : 'text-slate-400 hover:bg-white/5 hover:text-slate-100'
    }`;

  return (
    <div className="flex h-full overflow-hidden bg-[#1e1f22] text-slate-200">
      <nav className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-black/40 bg-[#2b2d30] py-2">
        <button
          type="button"
          title="Проект (Alt+1)"
          aria-label="Проект"
          aria-pressed={activePanel === 'explorer' && sidebarVisible}
          onClick={() => togglePanel('explorer')}
          className={panelButtonClass(activePanel === 'explorer' && sidebarVisible)}
        >
          {activePanel === 'explorer' && sidebarVisible && (
            <span className="absolute left-[-2px] top-1/2 h-6 w-0.5 -translate-y-1/2 rounded-r bg-blue-400" />
          )}
          <FolderTree size={20} />
        </button>

        <button
          type="button"
          title="AI-сессии (Alt+2)"
          aria-label="AI-сессии"
          aria-pressed={activePanel === 'ai' && sidebarVisible}
          onClick={() => togglePanel('ai')}
          className={panelButtonClass(activePanel === 'ai' && sidebarVisible)}
        >
          {activePanel === 'ai' && sidebarVisible && (
            <span className="absolute left-[-2px] top-1/2 h-6 w-0.5 -translate-y-1/2 rounded-r bg-blue-400" />
          )}
          <Sparkles size={20} />
          {sessionsCount > 0 && (
            <span className="absolute right-0.5 top-0.5 min-w-4 rounded-full bg-blue-600 px-1 text-center text-[10px] font-semibold leading-4 text-white">
              {sessionsCount}
            </span>
          )}
        </button>

        <div className="mt-auto flex flex-col items-center gap-1">
          {user?.role === 'admin' && (
            <button
              type="button"
              title="Администрирование"
              aria-label="Администрирование"
              onClick={() => navigate('/admin')}
              className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition hover:bg-white/5 hover:text-slate-100"
            >
              <Settings size={18} />
            </button>
          )}

          <div
            title={user?.displayName || user?.username}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-blue-600/30 text-xs font-semibold uppercase text-blue-300"
          >
            {(user?.displayName || user?.username || '?').slice(0, 1)}
          </div>

          <button
            type="button"
            title="Выйти"
            aria-label="Выйти"
            onClick={() => {
              logout();
              navigate('/login', { replace: true });
            }}
            className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition hover:bg-white/5 hover:text-red-400"
          >
            <LogOut size={18} />
          </button>
        </div>
      </nav>

      {sidebarVisible && (
        <aside className="flex w-72 shrink-0 flex-col border-r border-black/40 bg-[#2b2d30]">
          {activePanel === 'explorer' ? <ProjectExplorer /> : <AiSessionsPanel />}
        </aside>
      )}

      <main className="min-w-0 flex-1 overflow-hidden">
        <Outlet />
      </main>
    </div>
  );
}
