import { useEffect } from 'react';
import { Outlet, useNavigate } from 'react-router-dom';
import { FolderTree, GitCommitHorizontal, Globe2, LogOut, Settings, Sparkles } from 'lucide-react';
import { useAuthStore } from '@/modules/auth';
import {
  ProjectExplorer,
  useFileTreeStore,
  useProjectsStore,
} from '@/modules/projects';
import { AiSessionsPanel, useSessionsStore } from '@/modules/sessions';
import { CommitChangesPanel, useGitCommitStore } from '@/modules/git';
import { useWorkspaceStore } from '@/modules/workspace';
import {
  EditorWorkspaceBridge,
  LanguageSettingsDialog,
  useLanguageSettingsDialogStore,
} from '@/modules/editor';

export function AppLayout() {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const navigate = useNavigate();

  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const sessionsCount = useSessionsStore((s) => s.sessions.length);
  const { activePanel, sidebarVisible, togglePanel } = useWorkspaceStore();
  const toggleLanguageSettings = useLanguageSettingsDialogStore((s) => s.toggle);
  const commitModeOpen = activePanel === 'commit' && sidebarVisible;
  const commitModeChangeCount = useGitCommitStore((s) =>
    commitModeOpen && s.status?.isGitRepository ? s.status.entries.length : null,
  );
  const treeGitChangeCount = useFileTreeStore((s) =>
    s.gitEntries.reduce(
      (count, entry) => count + (entry.status === 'ignored' ? 0 : 1),
      0,
    ),
  );
  const gitChangeCount = commitModeChangeCount ?? treeGitChangeCount;

  const focusCommitMessage = () => {
    window.requestAnimationFrame(() => {
      document
        .querySelector<HTMLTextAreaElement>('[data-commit-message="true"]')
        ?.focus({ preventScroll: true });
    });
  };

  useEffect(() => {
    if (activeProjectId) {
      void useSessionsStore.getState().load(activeProjectId);
    } else {
      useSessionsStore.getState().reset();
    }
  }, [activeProjectId]);

  useEffect(() => {
    if (!activeProjectId && useWorkspaceStore.getState().activePanel === 'commit') {
      useWorkspaceStore.getState().setPanel('explorer');
    }
  }, [activeProjectId]);

  useEffect(() => {
    const git = useGitCommitStore.getState();
    if (commitModeOpen && activeProjectId) {
      if (!git.open || git.projectId !== activeProjectId) {
        git.openCommit(activeProjectId);
      }
    } else if (git.open) {
      git.closeCommit();
    }
  }, [commitModeOpen, activeProjectId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.code === 'KeyK' &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        if (event.repeat) return;
        const projectId = useProjectsStore.getState().activeProjectId;
        if (!projectId) return;
        useWorkspaceStore.getState().openCommitPanel();
        useGitCommitStore.getState().openCommit(projectId);
        focusCommitMessage();
        return;
      }

      // Ctrl+N браузер перехватывает сам (новое окно), поэтому рабочая
      // комбинация в браузере — Ctrl+Alt+N; Ctrl+N остаётся как алиас.
      if (
        event.code === 'KeyN' &&
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.getModifierState('AltGraph')
      ) {
        if (useWorkspaceStore.getState().activePanel !== 'ai') return;
        event.preventDefault();
        if (event.repeat) return;
        const projectId = useProjectsStore.getState().activeProjectId;
        const sessions = useSessionsStore.getState();
        if (!projectId || sessions.loading) return;
        void sessions.create(projectId);
        return;
      }

      // Ctrl+Alt+P переключает отображение списка изменений: дерево папок / плоский список.
      if (
        event.code === 'KeyP' &&
        event.altKey &&
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey
      ) {
        const workspace = useWorkspaceStore.getState();
        if (workspace.activePanel !== 'commit' || !workspace.sidebarVisible) return;
        event.preventDefault();
        if (event.repeat) return;
        useGitCommitStore.getState().toggleViewMode();
        return;
      }

      if (!event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.code === 'Digit1') {
        event.preventDefault();
        useWorkspaceStore.getState().togglePanel('explorer');
        const next = useWorkspaceStore.getState();
        if (next.activePanel === 'explorer' && next.sidebarVisible) {
          window.requestAnimationFrame(() => {
            document
              .querySelector<HTMLElement>('[role="tree"][aria-label="Файлы проекта"]')
              ?.focus({ preventScroll: true });
          });
        }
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
      <EditorWorkspaceBridge />
      <LanguageSettingsDialog />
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

        <button
          type="button"
          title={
            activeProjectId
              ? 'Коммит (Ctrl+K)'
              : 'Коммит (Ctrl+K) — сначала откройте проект'
          }
          aria-label="Коммит"
          aria-pressed={commitModeOpen}
          disabled={!activeProjectId}
          onClick={() => {
            if (!activeProjectId) return;
            const workspace = useWorkspaceStore.getState();
            const wasOpen = workspace.activePanel === 'commit' && workspace.sidebarVisible;
            workspace.togglePanel('commit');
            if (wasOpen) {
              useGitCommitStore.getState().closeCommit();
            } else {
              useGitCommitStore.getState().openCommit(activeProjectId);
              focusCommitMessage();
            }
          }}
          className={`${panelButtonClass(commitModeOpen)} disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-slate-400`}
        >
          {commitModeOpen && (
            <span className="absolute left-[-2px] top-1/2 h-6 w-0.5 -translate-y-1/2 rounded-r bg-blue-400" />
          )}
          <GitCommitHorizontal size={20} />
          {gitChangeCount > 0 && (
            <span className="absolute right-0.5 top-0.5 min-w-4 rounded-full bg-blue-600 px-1 text-center text-[10px] font-semibold leading-4 text-white">
              {gitChangeCount > 99 ? '99+' : gitChangeCount}
            </span>
          )}
        </button>

        <div className="mt-auto flex flex-col items-center gap-1">
          <button
            type="button"
            title="Языки и языковые серверы"
            aria-label="Языки"
            disabled={!activeProjectId}
            onClick={toggleLanguageSettings}
            className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition hover:bg-white/5 hover:text-slate-100 disabled:cursor-default disabled:opacity-40"
          >
            <Globe2 size={18} />
          </button>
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
          {activePanel === 'explorer' ? (
            <ProjectExplorer />
          ) : activePanel === 'ai' ? (
            <AiSessionsPanel />
          ) : (
            <CommitChangesPanel />
          )}
        </aside>
      )}

      <main className="min-w-0 flex-1 overflow-hidden">
        <Outlet />
      </main>
    </div>
  );
}
