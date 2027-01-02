import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  FileCode2,
  FileText,
  FoldVertical,
  FolderOpen,
  GitBranch,
  KeyRound,
  Loader2,
  MessageSquare,
  Settings,
  Sparkles,
  Square,
  UnfoldVertical,
  X,
} from 'lucide-react';
import { useAuthStore } from '@/modules/auth';
import {
  FolderPickerDialog,
  ProjectFileViewer,
  useFileTreeStore,
  useProjectsStore,
} from '@/modules/projects';
import {
  messageHasHarnessDetails,
  setAllHarnessActionsOpen,
  timelineHasHarnessDetails,
} from '@/modules/sessions/actionFolding';
import { useSessionsStore } from '@/modules/sessions';
import {
  presetRequiresOpenCodeAuth,
  useOpenCodeAuthStore,
} from '@/modules/opencode-auth';
import { SessionComposer, type ComposerInsertRequest } from '@/modules/sessions/components/SessionComposer';
import { SessionFormPanel } from '@/modules/sessions/components/SessionFormPanel';
import { SessionMessageList } from '@/modules/sessions/components/SessionMessageList';
import { SessionPermissionPanel } from '@/modules/sessions/components/SessionPermissionPanel';
import { SessionRunTimer } from '@/modules/sessions/components/SessionRunTimer';
import { findLastRunTiming } from '@/modules/sessions/runTimer';
import { SpecPicker } from '@/modules/sessions/components/SpecPicker';
import { SpecChip } from '@/modules/sessions/components/SpecChips';
import { requestSessionContentFocus } from '@/modules/sessions/sessionFocus';
import { openSessionById } from '@/modules/sessions/openSession';
import { describeSession } from '@/modules/sessions/sessionPresentation';
import {
  buildComposerTaskWarnings,
  planAutoDraftWorktree,
  resolveDraftTasks,
  resolveWorktreeToggle,
  type ComposerTaskWarning,
} from '@/modules/sessions/composerTaskState';
import { CommitMainView, GitHistoryMainView } from '@/modules/git';
import { TasksMainView, useTasksStore } from '@/modules/tasks';
import { SpecMainView } from '@/modules/spec';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { WorktreeConflictResolver } from '@/modules/workspace/components/WorktreeConflictResolver';
import { WorktreeMergeModal } from '@/modules/workspace/components/WorktreeMergeModal';
import type { OpencodeContextUsage } from '@/shared/types';
import {
  getSessionToolbarShortcut,
  SESSION_ALWAYS_OPEN_ACTIONS_SHORTCUT,
  SESSION_AUTO_SCROLL_SHORTCUT,
  SESSION_SAFE_MODE_SHORTCUT,
  SESSION_UNLIMITED_HEIGHT_SHORTCUT,
  SESSION_WORKTREE_MERGE_SHORTCUT,
} from '@/shared/ui/shortcuts';

/** Единая фиксированная высота нижнего дока AI-сессии (не зависит от содержимого). */
export const SESSION_DOCK_HEIGHT = 'clamp(460px, 54vh, 580px)';

function ToolbarSwitch({
  checked,
  onToggle,
  label,
  title,
  shortcut,
  showShortcut,
}: {
  checked: boolean;
  onToggle: () => void;
  label: string;
  title: string;
  shortcut?: string;
  showShortcut?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={title}
      onClick={onToggle}
      className={`relative flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition ${
        checked
          ? 'border-blue-500/50 bg-blue-600/20 text-blue-300'
          : 'border-slate-700 bg-[#1e1f22] text-slate-400 hover:border-slate-600 hover:text-slate-200'
      }`}
    >
      <span
        className={`relative inline-flex h-3.5 w-6 shrink-0 items-center rounded-full transition-colors ${
          checked ? 'bg-blue-500' : 'bg-slate-600'
        }`}
      >
        <span
          className={`absolute h-2.5 w-2.5 rounded-full bg-white shadow transition-transform ${
            checked ? 'translate-x-[13px]' : 'translate-x-[3px]'
          }`}
        />
      </span>
      <span className="whitespace-nowrap">{label}</span>
      {shortcut && (
        <kbd
          aria-hidden="true"
          className={`pointer-events-none absolute left-1/2 top-full z-30 mt-1 -translate-x-1/2 whitespace-nowrap rounded-md border border-slate-600 bg-[#1e1f22] px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none text-slate-100 shadow-lg transition-opacity duration-100 ${
            showShortcut ? 'opacity-100' : 'opacity-0'
          }`}
        >
          {shortcut}
        </kbd>
      )}
    </button>
  );
}

export function WorkspacePage() {
  const user = useAuthStore((s) => s.user);
  const { projects, activeProjectId, loading, error, openProject, setActiveProject } =
    useProjectsStore();
  const {
    sessions,
    activeSessionId,
    messages,
    messagesLoading,
    harnessPresets,
    defaultPresetId,
    streaming,
    reasoningStreaming,
    liveStatus,
    pending,
    liveActions,
    liveTimeline,
    forms,
    formError,
    permissions,
    liveContextUsage,
    liveRunTiming,
    stopping,
    busySessionIds,
    worktreeBusy,
    worktreeErrors,
    mergingWorktreeBySession,
    worktreeConflict,
    loadWorktreeConflict,
    connected,
    actionError,
    clearActionErrorFor,
    sendMessage,
    stopGeneration,
    replyForm,
    cancelForm,
    replyPermission,
    enableWorktree,
    cancelWorktree,
    setHarnessPreset,
    setSafeMode,
    setRoMode,
  } = useSessionsStore();
  const openCodeAuthStatus = useOpenCodeAuthStore((s) => s.status);
  const openCodeAuthLoaded = useOpenCodeAuthStore((s) => s.loaded);
  const openCodeAuthLoading = useOpenCodeAuthStore((s) => s.loading);
  const openOpenCodeAuthDialog = useOpenCodeAuthStore((s) => s.openDialog);
  const setPanel = useWorkspaceStore((s) => s.setPanel);
  const activePanel = useWorkspaceStore((s) => s.activePanel);
  const sidebarVisible = useWorkspaceStore((s) => s.sidebarVisible);
  const autoScroll = useWorkspaceStore((s) => s.autoScroll);
  const toggleAutoScroll = useWorkspaceStore((s) => s.toggleAutoScroll);
  const rawTools = useWorkspaceStore((s) => s.rawTools);
  const toggleRawTools = useWorkspaceStore((s) => s.toggleRawTools);
  const fullWidth = useWorkspaceStore((s) => s.fullWidth);
  const toggleFullWidth = useWorkspaceStore((s) => s.toggleFullWidth);
  const blockHeightUnlimited = useWorkspaceStore((s) => s.blockHeightUnlimited);
  const toggleBlockHeightUnlimited = useWorkspaceStore((s) => s.toggleBlockHeightUnlimited);
  const alwaysOpenActions = useWorkspaceStore((s) => s.alwaysOpenActions);
  const toggleAlwaysOpenActions = useWorkspaceStore((s) => s.toggleAlwaysOpenActions);
  const commitModeOpen = activePanel === 'commit' && sidebarVisible;
  const historyModeOpen = activePanel === 'history' && sidebarVisible;
  const openedFilePath = useFileTreeStore((s) => s.openedFilePath);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [altHeld, setAltHeld] = useState(false);
  const [presetMenuOpen, setPresetMenuOpen] = useState(false);
  const [specInsertRequest, setSpecInsertRequest] =
    useState<ComposerInsertRequest | null>(null);
  const [mergeModalOpen, setMergeModalOpen] = useState(false);
  const [composerSpecPaths, setComposerSpecPaths] = useState<string[]>([]);
  const [composerTaskPaths, setComposerTaskPaths] = useState<string[]>([]);
  const [composerTaskPathsSessionId, setComposerTaskPathsSessionId] = useState<string | null>(
    null,
  );
  const tasksMainView = useWorkspaceStore((s) => s.tasksMainView);
  const tasks = useTasksStore((s) => s.tasks);
  const tasksLoading = useTasksStore((s) => s.loading);
  const presetMenuRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const previousSessionRef = useRef<string | null>(null);
  const specInsertCounterRef = useRef(0);
  const precreateAttemptsRef = useRef<Set<string>>(new Set());
  const activeSessionIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!presetMenuOpen) return;
    const authStore = useOpenCodeAuthStore.getState();
    if (!authStore.loaded && !authStore.loading) {
      void authStore.refreshStatus();
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (!presetMenuRef.current?.contains(event.target as Node)) {
        setPresetMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPresetMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [presetMenuOpen]);

  const handleComposerSpecPathsChange = useCallback((relativePaths: string[]) => {
    setComposerSpecPaths((previous) => {
      if (
        previous.length === relativePaths.length &&
        previous.every((path, index) => path === relativePaths[index])
      ) {
        return previous;
      }
      return relativePaths;
    });
  }, []);

  const handleComposerTaskPathsChange = useCallback((taskPaths: string[]) => {
    setComposerTaskPathsSessionId(activeSessionIdRef.current);
    setComposerTaskPaths((previous) => {
      if (
        previous.length === taskPaths.length &&
        previous.every((path, index) => path === taskPaths[index])
      ) {
        return previous;
      }
      return taskPaths;
    });
  }, []);

  const requestSpecChange = useCallback(
    (change: {
      insert?: string[];
      remove?: string[];
      focusComposer?: boolean;
    }) => {
      if (!activeSessionId || pending || !connected) return;
      specInsertCounterRef.current += 1;
      setSpecInsertRequest({
        id: specInsertCounterRef.current,
        sessionId: activeSessionId,
        insert: change.insert,
        remove: change.remove,
        ...(change.focusComposer ? { focusComposer: true } : {}),
      });
    },
    [activeSessionId, pending, connected],
  );

  const handleInsertRequestApplied = useCallback((id: number) => {
    setSpecInsertRequest((current) =>
      current && current.id === id ? null : current,
    );
  }, []);

  useEffect(() => {
    setSpecInsertRequest((current) =>
      current && current.sessionId !== activeSessionId ? null : current,
    );
  }, [activeSessionId]);

  // Единая точка фокуса при смене активной сессии: ждёт загрузку сообщений
  // (см. sessionFocus.ts) и сама выбирает цель — SpecPicker, композер или ленту.
  useEffect(() => {
    const previous = previousSessionRef.current;
    previousSessionRef.current = activeSessionId;
    if (!activeSessionId || previous === activeSessionId) return;
    if (activePanel !== 'ai' || !sidebarVisible) return;
    requestSessionContentFocus(activeSessionId);
  }, [activeSessionId, activePanel, sidebarVisible]);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;
  const activeSession =
    sessions.find((s) => s.id === activeSessionId && s.projectId === activeProject?.id) ?? null;
  const activeConflict =
    worktreeConflict && activeSession && worktreeConflict.sessionId === activeSession.id
      ? worktreeConflict
      : null;
  const activeSessionMerging = Boolean(
    activeSession && mergingWorktreeBySession[activeSession.id],
  );
  const activeSessionBusy = Boolean(
    activeSession && (pending || busySessionIds[activeSession.id]),
  );
  const activeMergeError =
    actionError &&
    actionError.scope === 'merge' &&
    actionError.sessionId === activeSession?.id
      ? actionError
      : null;
  // В ленту чата — только ошибки действий этой сессии, не connection-ошибка.
  const sessionFeedError =
    actionError &&
    (actionError.scope === 'session' ||
      actionError.scope === 'send' ||
      actionError.scope === 'merge') &&
    (!actionError.sessionId || actionError.sessionId === activeSession?.id)
      ? actionError.message
      : null;
  const dockFixed = Boolean(activeSession?.safeMode);
  const chatVisible = Boolean(activeSession) && activePanel === 'ai';
  const activeSessionSafeMode = Boolean(activeSession?.safeMode);
  const sessionStarted = Boolean(
    activeSession &&
      (activeSession.opencodeSessionId ||
        activeSession.origin ||
        messages.length > 0 ||
        pending),
  );
  const activeSessionIdForTasks = activeSession?.id ?? null;
  activeSessionIdRef.current = activeSessionIdForTasks;
  const activeComposerTaskPaths = useMemo(
    () =>
      activeSessionIdForTasks && composerTaskPathsSessionId === activeSessionIdForTasks
        ? composerTaskPaths
        : [],
    [activeSessionIdForTasks, composerTaskPathsSessionId, composerTaskPaths],
  );
  const draftTasks = useMemo(
    () => resolveDraftTasks(tasks, activeComposerTaskPaths),
    [tasks, activeComposerTaskPaths],
  );
  const draftTaskIds = useMemo(
    () => draftTasks.map((task) => task.id),
    [draftTasks],
  );
  const draftWorktreeTasks = useMemo(
    () => draftTasks.filter((task) => task.worktree === true),
    [draftTasks],
  );
  const activeSessionRoMode = activeSession?.roMode === true;
  const composerTaskWarnings = useMemo<ComposerTaskWarning[]>(
    () =>
      buildComposerTaskWarnings(tasks, activeComposerTaskPaths, activeSession?.id ?? null, {
        tasksLoading,
        roMode: activeSessionRoMode,
      }),
    [tasks, activeComposerTaskPaths, activeSession?.id, tasksLoading, activeSessionRoMode],
  );

  // Автоматическое пред-создание worktree по задаче из черновика и его отмена
  // при удалении чипа/смене набора задач — до отправки первого сообщения.
  useEffect(() => {
    if (!activeSession) return;
    const sessionId = activeSession.id;
    const sessionPrefix = `${sessionId}:`;
    const activeWorktree = activeSession.worktree;
    for (const key of Array.from(precreateAttemptsRef.current)) {
      if (!key.startsWith(sessionPrefix)) continue;
      const rest = key.slice(sessionPrefix.length);
      if (rest.startsWith('cancel:')) {
        const branch = rest.slice('cancel:'.length);
        const wt = activeWorktree;
        const stillActive = Boolean(
          wt && !wt.mergedAt && !wt.missingAt && wt.branch === branch,
        );
        if (!stillActive || draftWorktreeTasks.length > 0) {
          precreateAttemptsRef.current.delete(key);
        }
      } else if (rest === 'clear-disable') {
        if (
          activeSession.worktreeDisabled !== true ||
          draftWorktreeTasks.length > 0
        ) {
          precreateAttemptsRef.current.delete(key);
        }
      } else if (!draftTaskIds.includes(rest)) {
        precreateAttemptsRef.current.delete(key);
      }
    }
    const plan = planAutoDraftWorktree({
      sessionId,
      worktree: activeSession.worktree ?? null,
      worktreeDisabled: activeSession.worktreeDisabled === true,
      sessionStarted,
      busy: Boolean(worktreeBusy[sessionId]),
      draftTaskIds,
      draftWorktreeTasks,
      attemptedKeys: precreateAttemptsRef.current,
      roMode: activeSessionRoMode,
    });
    if (!plan) return;
    precreateAttemptsRef.current.add(plan.key);
    if (plan.type === 'create') {
      void enableWorktree(sessionId, { taskId: plan.taskId }).catch(() => undefined);
    } else {
      void cancelWorktree(sessionId, { disableAuto: plan.disableAuto }).catch(() => undefined);
    }
  }, [
    activeSession,
    activeSessionRoMode,
    sessionStarted,
    worktreeBusy,
    draftTaskIds,
    draftWorktreeTasks,
    enableWorktree,
    cancelWorktree,
  ]);

  // Подхватываем активное разрешение конфликта при открытии/переключении сессии
  // и после перезагрузки страницы (GET .../worktree/conflict).
  useEffect(() => {
    const sessionId = activeSession?.id ?? null;
    if (!sessionId) return;
    void loadWorktreeConflict(sessionId).catch(() => undefined);
  }, [activeSession?.id, loadWorktreeConflict]);

  useEffect(() => {
    setMergeModalOpen(false);
  }, [activeSession?.id]);

  // Видимость открытого чата: панель `ai` активна, сайдбар видим, окно/вкладка
  // активны. Видимый чат помечает сессию прочитанной и не становится
  // непрочитанным при новом ответе; скрытый — наоборот.
  const [windowActive, setWindowActive] = useState(() =>
    typeof document === 'undefined'
      ? true
      : document.visibilityState === 'visible' && document.hasFocus(),
  );
  useEffect(() => {
    const updateWindowActive = () => {
      setWindowActive(document.visibilityState === 'visible' && document.hasFocus());
    };
    updateWindowActive();
    window.addEventListener('focus', updateWindowActive);
    window.addEventListener('blur', updateWindowActive);
    document.addEventListener('visibilitychange', updateWindowActive);
    return () => {
      window.removeEventListener('focus', updateWindowActive);
      window.removeEventListener('blur', updateWindowActive);
      document.removeEventListener('visibilitychange', updateWindowActive);
    };
  }, []);
  const visibleChatSessionId =
    activeSession && activePanel === 'ai' && sidebarVisible && windowActive
      ? activeSession.id
      : null;
  useEffect(() => {
    useSessionsStore.getState().setVisibleSession(visibleChatSessionId);
  }, [visibleChatSessionId]);
  useEffect(
    () => () => {
      useSessionsStore.getState().setVisibleSession(null);
    },
    [],
  );
  // Esc вне композера (фокус на тулбаре/потерян при disabled-композере/на body)
  // возвращает фокус в ленту, чтобы историю можно было прокручивать клавиатурой.
  useEffect(() => {
    if (!chatVisible) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.isComposing ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
      if (presetMenuOpen || permissions.length > 0 || forms.length > 0) return;
      const active = document.activeElement as HTMLElement | null;
      const panel = panelRef.current;
      if (active && active !== document.body && active !== document.documentElement) {
        if (!panel || !panel.contains(active)) return;
        if (active.closest('[data-chat-scroll="true"]')) return;
        // Esc из самого композера обрабатывает SessionComposer (с учётом IME).
        if (active.closest('[data-session-composer="true"]')) return;
        if (active.closest('input, textarea, select')) return;
      }
      const feed =
        panel?.querySelector<HTMLElement>('[data-chat-scroll="true"]') ??
        document.querySelector<HTMLElement>('[data-chat-scroll="true"]');
      if (!feed) return;
      event.preventDefault();
      event.stopPropagation();
      feed.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [chatVisible, presetMenuOpen, permissions.length, forms.length]);

  // Пока пользователь удерживает Alt, кнопки панели AI-сессии показывают свои Alt-связки.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Alt') {
        if (!event.ctrlKey && !event.metaKey && !event.shiftKey) setAltHeld(true);
        return;
      }
      const shortcut = getSessionToolbarShortcut(event);
      if (!shortcut || !chatVisible) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      switch (shortcut) {
        case 'safe-mode':
          void setSafeMode(!activeSessionSafeMode);
          break;
        case 'auto-scroll':
          toggleAutoScroll();
          break;
        case 'unlimited-height':
          toggleBlockHeightUnlimited();
          break;
        case 'always-open-actions':
          toggleAlwaysOpenActions();
          break;
        case 'worktree': {
          if (!activeSession) break;
          const toggle = resolveWorktreeToggle({
            worktree: activeSession.worktree ?? null,
            sessionStarted,
            busy: Boolean(pending || !connected || worktreeBusy[activeSession.id]),
            canEnable: true,
            worktreeDisabled: activeSession.worktreeDisabled === true,
          });
          if (toggle.action === 'enable') {
            void enableWorktree(activeSession.id, {
              taskId: draftWorktreeTasks[0]?.id ?? null,
            }).catch(() => undefined);
          } else if (toggle.action === 'disable') {
            void cancelWorktree(activeSession.id, { disableAuto: true }).catch(
              () => undefined,
            );
          }
          break;
        }
        case 'worktree-merge': {
          if (!activeSession || mergeModalOpen) break;
          const wt = activeSession.worktree ?? null;
          if (!wt) break;
          const isMerged = Boolean(wt.mergedAt);
          const isMissing = !isMerged && Boolean(wt.missingAt);
          if (isMerged || isMissing) break;
          if (activeConflict) {
            // Экран разрешения конфликта уже открыт (activeConflict рендерит
            // WorktreeConflictResolver): повторно не запрашиваем конфликт.
            break;
          }
          if (activeMergeError?.code === 'CONFLICT') {
            // Конфликт обнаружен, но сводка ещё не загружена — подхватываем
            // разрешение конфликта тем же запросом, что и клик по бейджу.
            void loadWorktreeConflict(activeSession.id).catch(() => undefined);
            break;
          }
          if (activeSessionMerging || activeSessionBusy) break;
          setMergeModalOpen(true);
          break;
        }
      }
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Alt') setAltHeld(false);
    };
    const handleBlur = () => setAltHeld(false);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('keyup', handleKeyUp, true);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('blur', handleBlur);
    };
  }, [
    chatVisible,
    activeSession,
    activeSessionSafeMode,
    sessionStarted,
    pending,
    connected,
    worktreeBusy,
    draftWorktreeTasks,
    enableWorktree,
    cancelWorktree,
    mergeModalOpen,
    activeConflict,
    activeMergeError,
    activeSessionMerging,
    activeSessionBusy,
    loadWorktreeConflict,
    setSafeMode,
    toggleAutoScroll,
    toggleBlockHeightUnlimited,
    toggleAlwaysOpenActions,
  ]);

  if (!activeProject) {
    return (
      <>
      <div className="flex h-full items-center justify-center overflow-y-auto bg-[#1e1f22] p-6 text-slate-300">
        <div className="w-full max-w-xl">
          <div className="mb-5 flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-600/20 text-blue-400">
              <Sparkles size={22} />
            </div>
            <div>
              <h1 className="text-xl font-semibold text-white">Dev Brain</h1>
              <p className="text-sm text-slate-400">
                Здравствуйте, {user?.displayName || user?.username}. Откройте проект, чтобы начать работу.
              </p>
            </div>
          </div>

          <div className="mb-5 flex flex-col items-center gap-3 rounded-xl border border-slate-700/70 bg-[#2b2d30] p-6 text-center">
            <p className="text-sm text-slate-400">
              Выберите папку проекта на сервере.
            </p>
            <button
              type="button"
              disabled={loading}
              onClick={() => setFolderPickerOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-500 disabled:cursor-default disabled:opacity-50"
            >
              <FolderOpen size={17} />
              Открыть проект
            </button>
          </div>

          {error && (
            <div className="mb-4 rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-2 text-sm text-red-300">
              {error}
            </div>
          )}

          {projects.length > 0 && (
            <div>
              <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
                Недавние проекты
              </div>
              <ul className="flex flex-col gap-1.5">
                {projects.map((project) => (
                  <li key={project.id}>
                    <button
                      type="button"
                      onClick={() => setActiveProject(project.id)}
                      className="flex w-full items-center gap-3 rounded-lg border border-transparent bg-[#2b2d30] px-3 py-2 text-left transition hover:border-blue-500/50 hover:bg-[#32353a]"
                    >
                      <FolderOpen size={16} className="shrink-0 text-blue-400" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-slate-200">{project.name}</span>
                        <span className="block truncate text-xs text-slate-500">{project.path}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
      {folderPickerOpen && (
        <FolderPickerDialog
          initialPath={null}
          onClose={() => setFolderPickerOpen(false)}
          onSelect={(selectedPath) => {
            setFolderPickerOpen(false);
            void openProject(selectedPath);
          }}
        />
      )}
      </>
    );
  }

  if (commitModeOpen) {
    return <CommitMainView />;
  }

  if (historyModeOpen) {
    return <GitHistoryMainView />;
  }

  if (activePanel === 'tasks') {
    return tasksMainView === 'spec' ? <SpecMainView /> : <TasksMainView />;
  }

  // Пока открыт обзор проекта (панель «Проект», Alt+1), чат AI-сессии не показываем.
  if (!activeSession || activePanel !== 'ai') {
    if (activePanel === 'explorer' && openedFilePath) {
      return <ProjectFileViewer />;
    }

    return (
      <div className="flex h-full items-center justify-center overflow-y-auto bg-[#1e1f22] p-6">
        <div className="w-full max-w-lg text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#2b2d30] text-slate-400">
            <FileCode2 size={26} />
          </div>
          <h2 className="text-lg font-semibold text-white">{activeProject.name}</h2>
          <p className="mt-1 break-all text-xs text-slate-500">{activeProject.path}</p>
          <p className="mt-4 text-sm leading-relaxed text-slate-400">
            {activePanel !== 'ai'
              ? 'Выберите файл в дереве проекта слева, чтобы открыть его. Чтобы перейти к чату с OpenCode harness, нажмите Alt+2.'
              : 'Проект открыт. Создайте AI-сессию в панели «AI-сессии» (Alt+2), чтобы начать работу с OpenCode harness.'}
          </p>
          <button
            type="button"
            onClick={() => setPanel('ai')}
            className="mt-5 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-500"
          >
            <MessageSquare size={16} />
            Перейти к AI-сессиям
          </button>
        </div>
      </div>
    );
  }

  const activePresetId =
    activeSession.harnessPresetId || defaultPresetId || harnessPresets[0]?.id || null;
  const activePreset = harnessPresets.find((preset) => preset.id === activePresetId) ?? null;
  const activePresetNeedsOpenCodeAuth = Boolean(
    activePreset && presetRequiresOpenCodeAuth(activePreset.model),
  );
  const hasCloudPreset = harnessPresets.some((preset) =>
    presetRequiresOpenCodeAuth(preset.model),
  );
  const openCodeAuthorized = openCodeAuthStatus?.authorized === true;
  const openCodeAuthLabel = [
    openCodeAuthStatus?.account?.label,
    openCodeAuthStatus?.account?.email,
  ]
    .filter(Boolean)
    .join(' · ');
  const showOpenCodeAuthWarning =
    activePresetNeedsOpenCodeAuth && openCodeAuthLoaded && !openCodeAuthorized;
  let persistedContextUsage: OpencodeContextUsage | null = null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const usage = messages[i].meta?.contextUsage;
    if (usage) {
      persistedContextUsage = usage;
      break;
    }
  }
  const contextUsage = pending
    ? (liveContextUsage ?? persistedContextUsage)
    : (persistedContextUsage ?? liveContextUsage);
  const lastRunTiming = pending ? null : findLastRunTiming(messages);
  const hasChatContent =
    messages.length > 0 ||
    pending ||
    Boolean(streaming || reasoningStreaming || liveTimeline.length > 0 || sessionFeedError);
  const harnessActionsCount =
    messages.reduce((count, message) => count + (message.actions?.length ?? 0), 0) +
    liveActions.length;
  const hasHarnessDetails =
    harnessActionsCount > 0 ||
    messages.some((message) => messageHasHarnessDetails(message)) ||
    timelineHasHarnessDetails(liveTimeline);
  const activeSessionPresentation = describeSession(activeSession);
  const worktree = activeSession.worktree ?? null;
  const worktreeOriginTitle = worktree
    ? activeSessionPresentation.worktreeOrigin === 'task'
      ? `Отдельную ветку включила задача «${
          worktree.taskTitle || worktree.taskId
        }» (${worktree.taskId}): у задачи в файле стоит флаг «Отдельная ветка» (worktree: true).`
      : 'Отдельная ветка включена вручную кнопкой «Ветка» в композере.'
    : null;

  return (
    <div
      ref={panelRef}
      data-ai-session-panel="true"
      className="flex h-full min-w-0 flex-col bg-[#1e1f22]"
    >
      <div className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-black/40 bg-[#2b2d30] px-4 py-1">
        <div className="flex min-w-0 items-center gap-2">
          <MessageSquare size={15} className="shrink-0 text-blue-400" />
          {activeSessionPresentation.title && (
            <span className="truncate text-sm font-medium text-slate-200">
              {activeSessionPresentation.title}
            </span>
          )}
          {activeSessionPresentation.chips.length > 0 && (
            <span className="flex min-w-0 flex-wrap items-center gap-1">
              {activeSessionPresentation.chips.map((chip) => (
                <SpecChip key={chip.token} chip={chip} />
              ))}
            </span>
          )}
          <span className="truncate text-xs text-slate-500">{activeProject.name}</span>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          {activeSessionPresentation.preparation && (
            <span
              data-session-preparation="true"
              title="Сессия помечена как подготовка к работе: не выполняет задачу и не меняет код проекта — актуализирует задачу (и при необходимости спецификацию) или помогает изучить/перепроверить выполненную задачу и ответить на вопрос по ней."
              className="flex shrink-0 items-center gap-1 rounded-md border border-teal-500/50 bg-teal-600/20 px-1.5 py-1 text-[11px] font-medium text-teal-200"
            >
              <FileText size={12} />
              Подготовка к работе
            </span>
          )}
          {worktree &&
            (() => {
              const isMerged = Boolean(worktree.mergedAt);
              const isMissing = !isMerged && Boolean(worktree.missingAt);
              const isActive = !isMerged && !isMissing;
              const hasConflict = Boolean(activeConflict);
              const mergeActionAvailable =
                isActive && !activeSessionBusy && !activeSessionMerging;
              const mergeShortcutHint = mergeActionAvailable
                ? `Клик или ${SESSION_WORKTREE_MERGE_SHORTCUT}`
                : 'Клик';
              const mergeDisabledReason = hasConflict
                ? null
                : activeSessionMerging
                  ? 'Вмерживание уже выполняется'
                  : activeSessionBusy
                    ? 'Сессия выполняется — мерж будет доступен после завершения'
                    : null;
              const titleLines = [
                `Отдельная ветка ${worktree.branch}${
                  worktree.baseBranch ? ` → ${worktree.baseBranch}` : ''
                } · ${
                  hasConflict
                    ? 'есть неразрешённый конфликт'
                    : isMerged
                      ? 'вмержена'
                      : isMissing
                        ? 'ветка потеряна'
                        : activeSessionMerging
                          ? 'вмерживание выполняется'
                          : 'не вмержена'
                }`,
                worktreeOriginTitle,
                hasConflict
                  ? `Есть активное разрешение конфликта слияния (${activeConflict?.conflictCount ?? 0} конфликтов). ${mergeShortcutHint} — открыть экран разрешения конфликтов.`
                  : isMerged
                    ? 'Ветка вмержена в основную squash-коммитом.'
                    : isMissing
                      ? 'Ветка или её worktree не найдены: возможно, удалены вручную. Вмерживание недоступно.'
                      : mergeDisabledReason
                        ? mergeDisabledReason
                        : `${
                            worktree.baseBranch
                              ? `${mergeShortcutHint} — влить ветку в основную ветку «${worktree.baseBranch}» одним squash-коммитом и удалить worktree`
                              : `${mergeShortcutHint} — влить ветку в основную ветку одним squash-коммитом и удалить worktree`
                          }. Незакоммиченные изменения worktree будут автоматически закоммичены.`,
              ].filter(Boolean) as string[];
              const title = titleLines.join('\n');
              const className = `relative flex shrink-0 items-center justify-center rounded-md border p-1.5 transition ${
                hasConflict
                  ? 'border-amber-500/60 bg-amber-600/20 text-amber-200 hover:bg-amber-600/35 disabled:cursor-default disabled:opacity-50'
                  : isMerged
                    ? 'cursor-default border-slate-700 bg-[#1e1f22] text-slate-500'
                    : isMissing
                      ? 'cursor-default border-rose-500/50 bg-rose-600/15 text-rose-200'
                      : 'border-violet-500/50 bg-violet-600/20 text-violet-200 hover:bg-violet-600/35 disabled:cursor-default disabled:opacity-50'
              }`;
              const commonProps = {
                'data-session-worktree-origin':
                  activeSessionPresentation.worktreeOrigin ?? undefined,
                'data-session-worktree-state': hasConflict
                  ? 'conflict'
                  : isMerged
                    ? 'merged'
                    : isMissing
                      ? 'missing'
                      : 'active',
                'data-session-worktree-conflict': hasConflict ? 'true' : undefined,
                title,
              };
              const icon = activeSessionMerging ? (
                <Loader2 size={13} className="animate-spin" />
              ) : hasConflict ? (
                <AlertTriangle size={13} />
              ) : (
                <GitBranch size={13} />
              );
              if (!isActive) {
                return (
                  <span {...commonProps} className={className}>
                    {icon}
                  </span>
                );
              }
              return (
                <button
                  {...commonProps}
                  type="button"
                  aria-label={
                    hasConflict
                      ? `Разрешить конфликт отдельной ветки ${worktree.branch}`
                      : `Отдельная ветка ${worktree.branch}: вмержить (squash)`
                  }
                  disabled={!hasConflict && (activeSessionMerging || activeSessionBusy)}
                  onClick={() => {
                    if (hasConflict) {
                      void loadWorktreeConflict(activeSession.id).catch(() => undefined);
                      return;
                    }
                    setMergeModalOpen(true);
                  }}
                  className={className}
                >
                  {icon}
                  {mergeActionAvailable && (
                    <kbd
                      aria-hidden="true"
                      className={`pointer-events-none absolute left-1/2 top-full z-30 mt-1 -translate-x-1/2 whitespace-nowrap rounded-md border border-slate-600 bg-[#1e1f22] px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none text-slate-100 shadow-lg transition-opacity duration-100 ${
                        altHeld ? 'opacity-100' : 'opacity-0'
                      }`}
                    >
                      {SESSION_WORKTREE_MERGE_SHORTCUT}
                    </kbd>
                  )}
                </button>
              );
            })()}

          {!activeConflict && activeMergeError && (
            <div
              data-session-merge-error="true"
              data-session-merge-error-code={activeMergeError.code ?? undefined}
              className="flex max-w-[360px] shrink-0 items-center gap-1 rounded-md border border-red-500/40 bg-red-950/40 px-2 py-1 text-[11px] text-red-200"
            >
              <AlertTriangle size={12} className="shrink-0 text-red-400" />
              <span className="min-w-0 truncate" title={activeMergeError.message}>
                {activeMergeError.message}
              </span>
              {activeMergeError.code && (
                <span className="shrink-0 font-mono text-[10px] opacity-70">
                  {activeMergeError.code}
                </span>
              )}
              <button
                type="button"
                title="Закрыть ошибку вмерживания"
                aria-label="Закрыть ошибку вмерживания"
                onClick={() => clearActionErrorFor('merge', activeSession.id)}
                className="shrink-0 rounded p-0.5 text-red-300/80 transition hover:bg-white/10 hover:text-red-200"
              >
                <X size={11} />
              </button>
            </div>
          )}

          {pending ? (
            <SessionRunTimer running timing={liveRunTiming} />
          ) : (
            <SessionRunTimer running={false} timing={lastRunTiming} />
          )}

          {pending && (
            <button
              type="button"
              onClick={() => {
                void stopGeneration().catch(() => undefined);
              }}
              disabled={stopping}
              title="Остановить harness и прервать текущий шаг"
              aria-label="Остановить генерацию"
              className="flex shrink-0 items-center gap-1.5 rounded-md border border-red-500/50 bg-red-950/40 px-2 py-1 text-xs font-medium text-red-200 transition hover:bg-red-900/50 disabled:cursor-default disabled:opacity-60"
            >
              {stopping ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Square size={12} className="fill-current" />
              )}
              <span className="whitespace-nowrap">Stop</span>
            </button>
          )}

          <div className="flex shrink-0 items-center overflow-hidden rounded-md border border-slate-700 bg-[#1e1f22]">
            <button
              type="button"
              title={
                alwaysOpenActions
                  ? 'Недоступно: включён режим «Все вызовы раскрыты»'
                  : 'Раскрыть все вызовы инструментов (Ctrl+Shift+=)'
              }
              aria-label="Раскрыть все вызовы инструментов"
              disabled={!hasHarnessDetails || alwaysOpenActions}
              onClick={() =>
                setAllHarnessActionsOpen(messages, liveActions, true, activeSession.id)
              }
              className="p-1.5 text-slate-400 transition hover:bg-white/5 hover:text-slate-100 disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-slate-400"
            >
              <UnfoldVertical size={14} />
            </button>
            <span className="h-4 w-px bg-slate-700/70" />
            <button
              type="button"
              title={
                alwaysOpenActions
                  ? 'Недоступно: включён режим «Все вызовы раскрыты»'
                  : 'Свернуть все вызовы инструментов (Ctrl+Shift+-)'
              }
              aria-label="Свернуть все вызовы инструментов"
              disabled={!hasHarnessDetails || alwaysOpenActions}
              onClick={() =>
                setAllHarnessActionsOpen(messages, liveActions, false, activeSession.id)
              }
              className="p-1.5 text-slate-400 transition hover:bg-white/5 hover:text-slate-100 disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-slate-400"
            >
              <FoldVertical size={14} />
            </button>
          </div>

          <ToolbarSwitch
            checked={alwaysOpenActions}
            onToggle={toggleAlwaysOpenActions}
            label="Все вызовы раскрыты"
            shortcut={SESSION_ALWAYS_OPEN_ACTIONS_SHORTCUT}
            showShortcut={altHeld}
            title={
              alwaysOpenActions
                ? `Плашки вызовов инструментов всегда раскрыты. Нажмите, чтобы вернуть ручное сворачивание (${SESSION_ALWAYS_OPEN_ACTIONS_SHORTCUT})`
                : `Плашки вызовов инструментов сворачиваются вручную. Нажмите, чтобы держать их всегда раскрытыми (${SESSION_ALWAYS_OPEN_ACTIONS_SHORTCUT})`
            }
          />

          <ToolbarSwitch
            checked={fullWidth}
            onToggle={toggleFullWidth}
            label="Во всю ширину"
            title={
              fullWidth
                ? 'Переписка занимает всю ширину панели. Нажмите, чтобы вернуть ограничение ширины'
                : 'Ширина переписки ограничена для удобства чтения. Нажмите, чтобы растянуть на всю панель'
            }
          />

          <ToolbarSwitch
            checked={blockHeightUnlimited}
            onToggle={toggleBlockHeightUnlimited}
            label="Без лимита высоты"
            shortcut={SESSION_UNLIMITED_HEIGHT_SHORTCUT}
            showShortcut={altHeld}
            title={
              blockHeightUnlimited
                ? `Блоки рассуждений и вызовов инструментов показаны целиком. Нажмите, чтобы вернуть фиксированную высоту (${SESSION_UNLIMITED_HEIGHT_SHORTCUT})`
                : `Блоки рассуждений и вызовов инструментов ограничены по высоте. Нажмите, чтобы показывать их целиком (${SESSION_UNLIMITED_HEIGHT_SHORTCUT})`
            }
          />

          <ToolbarSwitch
            checked={rawTools}
            onToggle={toggleRawTools}
            label="Raw JSON"
            title={
              rawTools
                ? 'Показан исходный JSON вызовов инструментов. Нажмите, чтобы перейти к читаемому виду'
                : 'Показан читаемый вид вызовов инструментов. Нажмите, чтобы показать исходный JSON'
            }
          />

          <ToolbarSwitch
            checked={autoScroll}
            onToggle={toggleAutoScroll}
            label="Автопрокрутка"
            shortcut={SESSION_AUTO_SCROLL_SHORTCUT}
            showShortcut={altHeld}
            title={
              autoScroll
                ? `Автопрокрутка к новым сообщениям включена. Нажмите, чтобы отключить (${SESSION_AUTO_SCROLL_SHORTCUT})`
                : `Автопрокрутка к новым сообщениям отключена. Нажмите, чтобы включить (${SESSION_AUTO_SCROLL_SHORTCUT})`
            }
          />

          <div className="relative" ref={presetMenuRef}>
            <button
              type="button"
              data-preset-trigger="true"
              title="Пресет harness"
              aria-label="Пресет harness"
              aria-expanded={presetMenuOpen}
              onClick={() => setPresetMenuOpen((open) => !open)}
              className={`flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition ${
                presetMenuOpen
                  ? 'border-blue-500/50 bg-blue-600/20 text-blue-300'
                  : 'border-slate-700 bg-[#1e1f22] text-slate-400 hover:border-slate-600 hover:text-slate-200'
              }`}
            >
              <Settings size={13} />
              <span className="max-w-[180px] truncate">
                {activePreset?.name || 'Пресет harness'}
              </span>
            </button>

            {presetMenuOpen && (
              <div className="absolute right-0 top-full z-20 mt-1.5 w-80 rounded-xl border border-slate-700 bg-[#2b2d30] p-2 shadow-xl">
                <div className="px-2 pb-1.5 pt-1 text-xs font-semibold text-slate-400">
                  Пресет harness
                </div>
                <div className="flex flex-col gap-1">
                  {harnessPresets.map((preset) => {
                    const selected = preset.id === activePresetId;
                    const cloud = presetRequiresOpenCodeAuth(preset.model);
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          void setHarnessPreset(preset.id);
                          setPresetMenuOpen(false);
                        }}
                        className={`flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left text-xs transition ${
                          selected
                            ? 'bg-blue-600/20 text-blue-200'
                            : 'text-slate-300 hover:bg-white/5'
                        }`}
                      >
                        <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center">
                          {selected && <Check size={13} />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-1.5 font-semibold">
                            <span>{preset.name}</span>
                            {cloud && (
                              <span
                                data-opencode-auth-preset-status={
                                  openCodeAuthorized ? 'authorized' : 'unauthorized'
                                }
                                className={`inline-flex items-center gap-1 rounded px-1 py-0.5 text-[10px] font-normal ${
                                  openCodeAuthorized
                                    ? 'bg-emerald-500/15 text-emerald-300'
                                    : 'bg-amber-500/15 text-amber-300'
                                }`}
                              >
                                {openCodeAuthorized
                                  ? 'OpenCode подключён'
                                  : 'Нужен вход в OpenCode'}
                              </span>
                            )}
                          </span>
                          {preset.description && (
                            <span className="mt-0.5 block text-slate-400">
                              {preset.description}
                            </span>
                          )}
                          <span className="mt-0.5 block truncate font-mono text-[10px] text-slate-500">
                            {preset.model}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                  {harnessPresets.length === 0 && (
                    <div className="px-2 py-1.5 text-xs text-slate-500">Пресеты не найдены</div>
                  )}
                </div>
                {hasCloudPreset && (
                  <div
                    data-opencode-auth-menu="true"
                    className="mt-1.5 space-y-1.5 border-t border-slate-700/60 px-2 pt-2"
                  >
                    {openCodeAuthorized ? (
                      <div className="flex items-start gap-1.5 text-[11px] text-emerald-200">
                        <CheckCircle2 size={12} className="mt-0.5 shrink-0" />
                        <span className="min-w-0 break-words">
                          OpenCode подключён
                          {openCodeAuthLabel ? `: ${openCodeAuthLabel}` : ''}
                        </span>
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="flex items-start gap-1.5 text-[11px] text-amber-200">
                          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                          <span className="min-w-0">
                            {openCodeAuthLoading && !openCodeAuthLoaded
                              ? 'Проверка авторизации OpenCode…'
                              : 'Облачным моделям нужен вход в OpenCode'}
                          </span>
                        </div>
                        <button
                          type="button"
                          data-opencode-auth-menu-login="true"
                          onClick={() => {
                            setPresetMenuOpen(false);
                            document
                              .querySelector<HTMLElement>('[data-preset-trigger="true"]')
                              ?.focus({ preventScroll: true });
                            openOpenCodeAuthDialog();
                          }}
                          className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-blue-600 px-2 py-1.5 text-[11px] font-semibold text-white transition hover:bg-blue-500"
                        >
                          <KeyRound size={12} />
                          Войти в OpenCode
                        </button>
                      </div>
                    )}
                  </div>
                )}
                {activePreset && (
                  <div className="mt-1 border-t border-slate-700/60 px-2 pt-1.5 text-[11px] text-slate-500">
                    Активный пресет: {activePreset.name}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <div
        data-session-content-area="true"
        data-session-conflict-active={activeConflict ? 'true' : undefined}
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        {activeConflict ? (
          <WorktreeConflictResolver
            sessionId={activeSession.id}
            conflict={activeConflict}
          />
        ) : messagesLoading ? (
          <div
            data-chat-scroll="true"
            tabIndex={-1}
            className="min-h-0 flex-1 overflow-y-auto p-5 text-sm text-slate-500 outline-none"
          >
            Загрузка сообщений…
          </div>
        ) : hasChatContent ? (
          <SessionMessageList
            sessionId={activeSession.id}
            messages={messages}
            streaming={streaming}
            reasoningStreaming={reasoningStreaming}
            liveStatus={liveStatus}
            pending={pending}
            liveActions={liveActions}
            liveTimeline={liveTimeline}
            error={sessionFeedError}
            projectPath={activeProject.path}
            rawTools={rawTools}
          />
        ) : (
          <SpecPicker
            key={`${activeProject.id}:${activeSession.id}`}
            projectId={activeProject.id}
            projectPath={activeProject.path}
            fullWidth={fullWidth}
            selectedPaths={composerSpecPaths}
            selectedTaskPaths={activeComposerTaskPaths}
            onInsertPaths={(relativePaths, options) =>
              requestSpecChange({
                insert: relativePaths,
                focusComposer: options?.focusComposer,
              })
            }
            onRemovePaths={(relativePaths) =>
              requestSpecChange({ remove: relativePaths })
            }
          />
        )}
        {!activeConflict && composerTaskWarnings.length > 0 && (
          <div
            data-composer-task-warnings="true"
            className="pointer-events-none absolute bottom-3 right-4 z-20 flex w-full max-w-md flex-col items-end gap-1.5"
          >
            {composerTaskWarnings.map((warning) => (
              <div
                key={`${warning.kind}:${warning.taskId}`}
                data-composer-task-warning={warning.kind}
                data-composer-task-status={warning.status}
                data-composer-task-id={warning.taskId}
                data-composer-task-executing-session={
                  warning.executingSessionId ?? undefined
                }
                data-composer-task-worktree-done-session={
                  warning.worktreeDoneSessionId ?? undefined
                }
                title={warning.message}
                onClick={
                  warning.worktreeDoneSessionId
                    ? () => openSessionById(warning.worktreeDoneSessionId as string)
                    : undefined
                }
                className={`flex max-w-full items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] leading-snug shadow-lg ${
                  warning.kind === 'preparation'
                    ? 'border-amber-500/50 bg-amber-950/85 text-amber-100'
                    : warning.kind === 'in-progress'
                      ? 'border-orange-500/50 bg-orange-950/85 text-orange-100'
                      : warning.kind === 'worktree-done'
                        ? 'pointer-events-auto cursor-pointer border-emerald-500/50 bg-violet-950/85 text-emerald-100 transition hover:border-emerald-400 hover:bg-violet-900/90'
                        : 'border-rose-500/50 bg-rose-950/85 text-rose-100'
                }`}
              >
                <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                <span className="min-w-0 break-words">{warning.message}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {!activeConflict && (
      <div
        data-session-dock="true"
        data-session-dock-fixed={dockFixed ? 'true' : undefined}
        className={`flex shrink-0 flex-col ${
          dockFixed ? 'min-h-0 overflow-hidden' : ''
        }`}
        style={
          dockFixed
            ? ({
                '--session-dock-height': SESSION_DOCK_HEIGHT,
                height: 'var(--session-dock-height)',
              } as CSSProperties)
            : undefined
        }
      >
        {showOpenCodeAuthWarning && (
          <div
            data-opencode-auth-required-hint="true"
            className="mx-3 mt-3 flex shrink-0 flex-wrap items-center gap-2 rounded-lg border border-amber-500/50 bg-amber-950/40 px-3 py-2 text-xs text-amber-100"
          >
            <AlertTriangle size={13} className="shrink-0 text-amber-300" />
            <span className="min-w-0 flex-1">
              Для облачного пресета «{activePreset?.name}» нужен вход в OpenCode. Войдите в
              аккаунт перед отправкой сообщения.
            </span>
            <button
              type="button"
              data-opencode-auth-login-cta="true"
              onClick={() => {
                setPresetMenuOpen(false);
                document
                  .querySelector<HTMLElement>('[data-preset-trigger="true"]')
                  ?.focus({ preventScroll: true });
                openOpenCodeAuthDialog();
              }}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-blue-500"
            >
              <KeyRound size={12} />
              Войти в OpenCode
            </button>
          </div>
        )}
        {permissions.length > 0 ? (
          <SessionPermissionPanel
            key={permissions[0].request.id}
            permission={permissions[0]}
            permissionsCount={permissions.length}
            projectPath={activeProject.path}
            onReply={replyPermission}
            docked={dockFixed}
          />
        ) : forms.length > 0 ? (
          <SessionFormPanel
            key={forms[0].id}
            form={forms[0]}
            formsCount={forms.length}
            formError={formError}
            onSubmit={replyForm}
            onCancel={cancelForm}
            docked={dockFixed}
          />
        ) : (
          <SessionComposer
            key={activeSession.id}
            sessionId={activeSession.id}
            disabled={pending || !connected}
            safeMode={Boolean(activeSession.safeMode)}
            onToggleSafeMode={() => void setSafeMode(!activeSession.safeMode)}
            roMode={Boolean(activeSession.roMode)}
            onToggleRoMode={() => void setRoMode(!activeSession.roMode)}
            worktree={activeSession.worktree ?? null}
            worktreeDisabled={activeSession.worktreeDisabled === true}
            sessionStarted={sessionStarted}
            onEnableWorktree={() => {
              void enableWorktree(activeSession.id, {
                taskId: draftWorktreeTasks[0]?.id ?? null,
              }).catch(() => undefined);
            }}
            onDisableWorktree={() => {
              void cancelWorktree(activeSession.id, { disableAuto: true }).catch(
                () => undefined,
              );
            }}
            enablingWorktree={Boolean(worktreeBusy[activeSession.id])}
            worktreeError={worktreeErrors[activeSession.id] ?? null}
            showAltShortcut={altHeld}
            contextUsage={contextUsage}
            onSend={sendMessage}
            docked={dockFixed}
            insertRequest={
              specInsertRequest && specInsertRequest.sessionId === activeSession.id
                ? specInsertRequest
                : null
            }
            onInsertRequestApplied={handleInsertRequestApplied}
            onSpecTokensChange={handleComposerSpecPathsChange}
            onTaskTokensChange={handleComposerTaskPathsChange}
          />
        )}
      </div>
      )}

      {mergeModalOpen && activeSession && worktree && activeProject && (
        <WorktreeMergeModal
          sessionId={activeSession.id}
          projectId={activeProject.id}
          worktree={worktree}
          onClose={() => setMergeModalOpen(false)}
        />
      )}
    </div>
  );
}
