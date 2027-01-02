import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Outlet, useNavigate } from 'react-router-dom';
import {
  FolderTree,
  GitCommitHorizontal,
  Globe2,
  History,
  ListTodo,
  LogOut,
  Settings,
  Sparkles,
} from 'lucide-react';
import { useAuthStore } from '@/modules/auth';
import {
  ProjectExplorer,
  SystemFilesDialog,
  useFileTreeStore,
  useProjectsStore,
} from '@/modules/projects';
import { AiSessionsPanel, useSessionsStore } from '@/modules/sessions';
import { HARNESS_STEP_EVENT } from '@/modules/sessions/harnessNavigation';
import { sessionNeedsAttention } from '@/modules/sessions/sessionAttention';
import { requestSessionContentFocus } from '@/modules/sessions/sessionFocus';
import {
  CommitChangesPanel,
  GitHistoryPanel,
  GitRollbackConfirmDialog,
  resolveRollbackTarget,
  useGitCommitStore,
  useGitHistoryStore,
  useGitRollbackStore,
} from '@/modules/git';
import { SpecViewSwitcher, TasksPanel, useTasksStore } from '@/modules/tasks';
import { useSpecStore } from '@/modules/spec';
import {
  RuntimeApplyOverlay,
  RuntimeConfirmDialog,
  RuntimeErrorNotice,
  isRuntimeApplyInProgress,
  useRuntimeStore,
} from '@/modules/runtime';
import { RunNotificationToastHost } from '@/modules/notifications';
import { OpenCodeAuthDialogHost } from '@/modules/opencode-auth';
import { HelpMenu } from './HelpMenu';
import { EnvironmentNotice } from './EnvironmentNotice';
import { PANEL_WIDTH_STEP, useWorkspaceStore } from '@/modules/workspace';
import {
  CloseUnsavedConfirmDialog,
  EditorWorkspaceBridge,
  LanguageSettingsDialog,
  useEditorStore,
  useLanguageSettingsDialogStore,
} from '@/modules/editor';
import {
  closeActiveEditorTab,
  rebuildProject,
  switchEditorTab,
} from '@/modules/editor/commands';
import {
  getEditorTabNavigationShortcut,
  getHarnessStepShortcut,
  getPanelResizeShortcut,
  getTaskStatusFilterShortcut,
  isCloseEditorTabShortcut,
  isCopyRelativePathShortcut,
  isGitRollbackShortcut,
  isTasksCreateMenuShortcut,
  isTasksSortShortcut,
  TASKS_CREATE_MENU_OPEN_EVENT,
  TASKS_SORT_OPEN_EVENT,
} from '@/shared/ui/shortcuts';

/**
 * Подсветка активной области рабочей области по фокусу (сайдбар или основная
 * область, настройка `workspace.focusZoneHighlight`).
 * Слушает focusin/focusout/blur на уровне документа и выставляет на корневом
 * контейнере `data-focus-zone="sidebar" | "main"` (атрибут меняется напрямую
 * в DOM, без ререндеров React-дерева). Фокус вне пары «сайдбар ↔ основная
 * область» (activity bar, меню, диалоги, потеря фокуса окном) даёт
 * нейтральное состояние без подсветки. При выключенной настройке атрибут
 * снимается и слушатели не монтируются.
 */
const FOCUS_OVERLAY_SELECTOR = [
  '[aria-modal="true"]',
  '[role="dialog"]',
  '[role="menu"]',
  '[data-tasks-context-menu="true"]',
  '[data-session-context-menu="true"]',
  '[data-help-menu="true"]',
  '[data-f1-menu="true"]',
  '[data-tasks-sort-list="true"]',
  '[data-tasks-create-menu="true"]',
].join(', ');

function useFocusZoneHighlight(
  rootRef: RefObject<HTMLDivElement | null>,
  enabled: boolean,
) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const setZone = (zone: 'sidebar' | 'main' | null) => {
      if (zone) {
        if (root.getAttribute('data-focus-zone') !== zone) {
          root.setAttribute('data-focus-zone', zone);
        }
      } else if (root.hasAttribute('data-focus-zone')) {
        root.removeAttribute('data-focus-zone');
      }
    };

    // Подсветка выключена настройкой — снимаем атрибут и не подписываемся на события.
    if (!enabled) {
      setZone(null);
      return;
    }

    const resolveZone = (target: Element | null): 'sidebar' | 'main' | null => {
      if (!target || !root.contains(target)) return null;
      if (target.closest(FOCUS_OVERLAY_SELECTOR)) return null;
      if (document.querySelector(FOCUS_OVERLAY_SELECTOR)) return null;
      if (target.closest('[data-workspace-sidebar="true"]')) return 'sidebar';
      if (target.closest('[data-workspace-main="true"]')) return 'main';
      return null;
    };

    let windowFocused = document.hasFocus();

    const recompute = () => {
      if (!windowFocused) {
        setZone(null);
        return;
      }
      setZone(resolveZone(document.activeElement));
    };

    const handleFocusIn = (event: FocusEvent) => {
      windowFocused = true;
      setZone(resolveZone(event.target as Element | null));
    };

    const handleFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget as Element | null;
      if (next) {
        setZone(resolveZone(next));
        return;
      }
      // Фокус ушёл в никуда (body/окно) — пересчитываем после завершения события.
      window.requestAnimationFrame(recompute);
    };

    const handleWindowBlur = () => {
      windowFocused = false;
      setZone(null);
    };
    const handleWindowFocus = () => {
      windowFocused = true;
      recompute();
    };

    // Меню/диалог может открыться без переноса фокуса (например, по правому клику) —
    // пересчитываем зону после пользовательского действия, когда DOM уже обновлён.
    let scheduled = false;
    const scheduleRecompute = () => {
      if (scheduled) return;
      scheduled = true;
      window.requestAnimationFrame(() => {
        scheduled = false;
        recompute();
      });
    };

    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('focusout', handleFocusOut);
    document.addEventListener('click', scheduleRecompute, true);
    document.addEventListener('contextmenu', scheduleRecompute, true);
    document.addEventListener('keydown', scheduleRecompute, true);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('focus', handleWindowFocus);
    recompute();

    return () => {
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('focusout', handleFocusOut);
      document.removeEventListener('click', scheduleRecompute, true);
      document.removeEventListener('contextmenu', scheduleRecompute, true);
      document.removeEventListener('keydown', scheduleRecompute, true);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('focus', handleWindowFocus);
      setZone(null);
    };
  }, [rootRef, enabled]);
}

export function AppLayout() {
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const navigate = useNavigate();

  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const attentionSessionsCount = useSessionsStore((s) => {
    const context = {
      activeSessionId: s.activeSessionId,
      pending: s.pending,
      busySessionIds: s.busySessionIds,
    };
    return s.sessions.reduce(
      (count, session) =>
        count + (sessionNeedsAttention(session, context) ? 1 : 0),
      0,
    );
  });
  const { activePanel, sidebarVisible, togglePanel, sidebarWidths } = useWorkspaceStore();
  const focusZoneHighlight = useWorkspaceStore((s) => s.focusZoneHighlight);
  const tasksSidebarView = useWorkspaceStore((s) => s.tasksSidebarView);
  const setTasksSidebarView = useWorkspaceStore((s) => s.setTasksSidebarView);
  const toggleLanguageSettings = useLanguageSettingsDialogStore((s) => s.toggle);
  const commitModeOpen = activePanel === 'commit' && sidebarVisible;
  const historyModeOpen = activePanel === 'history' && sidebarVisible;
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
  const outlineOpen = useEditorStore((s) => s.outlineOpen);

  const [f1MenuOpen, setF1MenuOpen] = useState(false);
  const [f1SubmenuOpen, setF1SubmenuOpen] = useState(false);
  const [f1Notice, setF1Notice] = useState<string | null>(null);
  const f1PendingRef = useRef(false);
  const f1TimerRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const workspaceRootRef = useRef<HTMLDivElement | null>(null);
  useFocusZoneHighlight(workspaceRootRef, focusZoneHighlight);

  const showNotice = useCallback((text: string) => {
    setF1Notice(text);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null;
      setF1Notice(null);
    }, 2200);
  }, []);

  const closeF1Menu = useCallback(() => {
    f1PendingRef.current = false;
    setF1MenuOpen(false);
    setF1SubmenuOpen(false);
    if (f1TimerRef.current !== null) {
      window.clearTimeout(f1TimerRef.current);
      f1TimerRef.current = null;
    }
  }, []);

  const revealActiveFileInProjectView = useCallback(() => {
    const editorState = useEditorStore.getState();
    const activeTab = editorState.tabs.find((tab) => tab.uri === editorState.activeUri);
    const treeState = useFileTreeStore.getState();
    const relativePath = activeTab?.relativePath ?? treeState.openedFilePath;
    if (!relativePath) {
      showNotice('Нет открытого файла для поиска в Project View');
      return;
    }
    useWorkspaceStore.getState().setPanel('explorer');
    void treeState.revealPath(relativePath).then((found) => {
      if (!found) {
        showNotice('Файл не найден в дереве проекта');
        return;
      }
      window.requestAnimationFrame(() => {
        window.dispatchEvent(new CustomEvent('dev-brain:focus-explorer'));
      });
    });
  }, [showNotice]);

  const copyRelativePath = useCallback(() => {
    if (!useProjectsStore.getState().activeProjectId) return;
    const treeState = useFileTreeStore.getState();
    const editorState = useEditorStore.getState();
    const activeTab =
      editorState.tabs.find((tab) => tab.uri === editorState.activeUri) ?? null;
    const treeElement = document.querySelector<HTMLElement>(
      '[role="tree"][aria-label="Файлы проекта"]',
    );
    const treeFocused = Boolean(
      treeElement &&
        document.activeElement &&
        treeElement.contains(document.activeElement),
    );
    const selectedPath = treeState.selectedPath || null;
    const activeFilePath = activeTab?.relativePath || null;
    const relativePath = treeFocused
      ? selectedPath ?? activeFilePath
      : activeFilePath ?? selectedPath;
    if (!relativePath) {
      showNotice('Нет выбранного файла или папки');
      return;
    }
    const clipboard = navigator.clipboard;
    if (!clipboard?.writeText) {
      showNotice('Буфер обмена недоступен');
      return;
    }
    void clipboard.writeText(relativePath).then(
      () => showNotice(`Скопирован путь: ${relativePath}`),
      () => showNotice('Не удалось скопировать путь'),
    );
  }, [showNotice]);

  const revealActiveFileInTasksSpecView = useCallback(async () => {
    const editorState = useEditorStore.getState();
    const activeTab = editorState.tabs.find((tab) => tab.uri === editorState.activeUri);
    const treeState = useFileTreeStore.getState();
    const relativePath = activeTab?.relativePath ?? treeState.openedFilePath ?? null;
    if (!relativePath) {
      showNotice('Нет открытого файла для перехода в «Задачи и спецификация»');
      return;
    }
    if (!useProjectsStore.getState().activeProjectId) {
      showNotice('Сначала откройте проект');
      return;
    }
    if (relativePath.startsWith('.spec/')) {
      const workspace = useWorkspaceStore.getState();
      void useTasksStore.getState().selectTask(null);
      workspace.setTasksSidebarView('all');
      workspace.setTasksMainView('spec');
      workspace.setPanel('tasks');
      await useSpecStore.getState().openPath(relativePath);
      return;
    }
    if (relativePath.startsWith('.task-manager/')) {
      const projectId = useProjectsStore.getState().activeProjectId;
      let tasksState = useTasksStore.getState();
      if (tasksState.projectId !== projectId) {
        await tasksState.load(projectId);
        tasksState = useTasksStore.getState();
      }
      const taskId = relativePath.slice('.task-manager/'.length).replace(/\.md$/i, '');
      const task =
        tasksState.tasks.find((item) => item.path === relativePath) ??
        tasksState.tasks.find((item) => item.id === taskId) ??
        null;
      if (!task) {
        showNotice('Задача для открытого файла не найдена');
        return;
      }
      useWorkspaceStore.getState().setPanel('tasks');
      await tasksState.selectTask(task.id);
      return;
    }
    showNotice('Переход в «Задачи и спецификация» доступен только для файлов .spec/ и .task-manager/');
  }, [showNotice]);

  const selectF1SubmenuTarget = useCallback(
    (target: 'project' | 'tasks') => {
      closeF1Menu();
      if (target === 'project') {
        revealActiveFileInProjectView();
      } else {
        void revealActiveFileInTasksSpecView();
      }
    },
    [closeF1Menu, revealActiveFileInProjectView, revealActiveFileInTasksSpecView],
  );

  const selectF1Target = useCallback(
    (digit: '1' | '2' | '3') => {
      if (digit === '1') {
        setF1SubmenuOpen(true);
        if (f1TimerRef.current !== null) window.clearTimeout(f1TimerRef.current);
        f1TimerRef.current = window.setTimeout(() => {
          f1TimerRef.current = null;
          f1PendingRef.current = false;
          setF1MenuOpen(false);
          setF1SubmenuOpen(false);
        }, 4000);
        return;
      }
      closeF1Menu();
      if (digit === '2') {
        showNotice('Закладки пока не реализованы');
      } else {
        const store = useEditorStore.getState();
        const next = !store.outlineOpen;
        store.setOutlineOpen(next);
        showNotice(next ? 'Структура файла включена' : 'Структура файла выключена');
      }
    },
    [closeF1Menu, showNotice],
  );

  const openF1Menu = useCallback(() => {
    if (f1PendingRef.current) {
      closeF1Menu();
      return;
    }
    f1PendingRef.current = true;
    setF1MenuOpen(true);
    setF1SubmenuOpen(false);
    if (f1TimerRef.current !== null) window.clearTimeout(f1TimerRef.current);
    f1TimerRef.current = window.setTimeout(() => {
      f1TimerRef.current = null;
      f1PendingRef.current = false;
      setF1MenuOpen(false);
      setF1SubmenuOpen(false);
    }, 4000);
  }, [closeF1Menu]);

  useEffect(
    () => () => {
      if (f1TimerRef.current !== null) window.clearTimeout(f1TimerRef.current);
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    },
    [],
  );

  // Единственный опрос /runtime/status на приложение; таймеры и слушатели
  // focus/visibilitychange снимаются при размонтировании AppLayout.
  useEffect(() => useRuntimeStore.getState().start(), []);

  const focusCommitFileList = () => {
    const focus = () => {
      document
        .querySelector<HTMLElement>('[data-commit-file-list="true"]')
        ?.focus({ preventScroll: true });
    };
    window.requestAnimationFrame(() => {
      focus();
      window.requestAnimationFrame(focus);
    });
  };

  const focusTasksSidebarList = () => {
    const focus = () => {
      document
        .querySelector<HTMLElement>('[data-tasks-list="true"]')
        ?.focus({ preventScroll: true });
    };
    window.requestAnimationFrame(() => {
      focus();
      window.requestAnimationFrame(focus);
    });
  };

  const focusGitHistoryList = () => {
    const focus = () => {
      document
        .querySelector<HTMLElement>('[data-git-history-list="true"]')
        ?.focus({ preventScroll: true });
    };
    window.requestAnimationFrame(() => {
      focus();
      window.requestAnimationFrame(focus);
    });
  };

  useEffect(() => {
    if (activeProjectId) {
      void useSessionsStore.getState().load(activeProjectId);
    } else {
      useSessionsStore.getState().reset();
    }
    void useTasksStore.getState().load(activeProjectId);
  }, [activeProjectId]);

  // Git-статусы в деревьях спецификации/задач и в бейдже изменений нужны и без
  // смонтированного ProjectExplorer (панель «Проект» скрыта или не активна).
  useEffect(() => {
    if (activePanel === 'explorer' && sidebarVisible) return;
    useFileTreeStore.getState().init(activeProjectId ?? null);
  }, [activePanel, sidebarVisible, activeProjectId]);

  useEffect(() => {
    const panel = useWorkspaceStore.getState().activePanel;
    if (!activeProjectId && (panel === 'commit' || panel === 'tasks' || panel === 'history')) {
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
    const history = useGitHistoryStore.getState();
    if (historyModeOpen && activeProjectId) {
      if (!history.open || history.projectId !== activeProjectId) {
        history.openHistory(activeProjectId);
      }
    } else if (history.open) {
      history.closeHistory();
    }
  }, [historyModeOpen, activeProjectId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // На время блокирующего оверлея применения/отката релиза глобальные
      // хоткеи недоступны.
      if (isRuntimeApplyInProgress(useRuntimeStore.getState())) return;
      // Открыто модальное подтверждение отката: глобальные хоткеи не должны
      // работать под ним, клавиатуру обрабатывает сам диалог.
      if (useGitRollbackStore.getState().request) return;

      // Ctrl/Cmd+Alt+Z (как Rollback в WebStorm): откат локальных изменений
      // выбранного файла/папки или активного файла в текущем разделе.
      if (isGitRollbackShortcut(event)) {
        const blocked =
          f1PendingRef.current ||
          Boolean(
            document.querySelector(
              '[aria-modal="true"], [role="dialog"], [role="menu"], [data-tasks-context-menu="true"], [data-session-context-menu="true"], [data-help-menu="true"], [data-f1-menu="true"], [data-tasks-sort-list="true"], [data-tasks-create-menu="true"]',
            ),
          );
        if (blocked) return;
        const target = resolveRollbackTarget();
        if (!target) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        useGitRollbackStore.getState().requestRollback(target);
        return;
      }

      const isMod = event.ctrlKey || event.metaKey;

      // Alt+Insert в разделе «Задачи и спецификация»: меню создания
      // (директория / спека / задача). Shift+Insert здесь больше не перехватывается.
      if (isTasksCreateMenuShortcut(event)) {
        const workspace = useWorkspaceStore.getState();
        const target = event.target as HTMLElement | null;
        const activeElement = document.activeElement as HTMLElement | null;
        const editableSelector =
          'input, textarea, select, [contenteditable="true"], [contenteditable=""], .monaco-editor, [data-tasks-speed-search="true"]';
        const blocked =
          Boolean(target?.closest(editableSelector)) ||
          Boolean(activeElement?.closest(editableSelector)) ||
          f1PendingRef.current ||
          Boolean(
            document.querySelector(
              '[aria-modal="true"], [role="dialog"], [role="menu"], [data-tasks-context-menu="true"], [data-session-context-menu="true"], [data-help-menu="true"], [data-f1-menu="true"], [data-tasks-sort-list="true"], [data-tasks-create-menu="true"]',
            ),
          );
        const tasksPanelActive =
          workspace.activePanel === 'tasks' &&
          workspace.sidebarVisible &&
          Boolean(useProjectsStore.getState().activeProjectId) &&
          Boolean(document.querySelector('[data-tasks-panel="true"]'));
        if (!blocked && tasksPanelActive) {
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          window.dispatchEvent(new CustomEvent(TASKS_CREATE_MENU_OPEN_EVENT));
          return;
        }
      }

      // Ctrl+Shift+C: копировать относительный путь выбранного файла/папки,
      // перехватывая браузерное сочетание открытия DevTools.
      if (isCopyRelativePathShortcut(event)) {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        copyRelativePath();
        return;
      }

      // Ctrl+S как в WebStorm: сохранить все изменённые буферы и запустить пересборку.
      if (event.code === 'KeyS' && isMod && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        void rebuildProject();
        return;
      }

      // Alt+F1 — выбор цели перехода (1 → подпункт Project View / Задачи и спецификация,
      // 2 — закладки, 3 — структура файла).
      if (event.code === 'F1' && event.altKey && !isMod && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        openF1Menu();
        return;
      }

      if (f1PendingRef.current) {
        if (f1SubmenuOpen) {
          const submenuMatch = /^(Digit|Numpad)([12])$/.exec(event.code);
          if (submenuMatch && !event.altKey && !isMod) {
            event.preventDefault();
            event.stopPropagation();
            if (event.repeat) return;
            selectF1SubmenuTarget(submenuMatch[2] === '1' ? 'project' : 'tasks');
            return;
          }
          if (event.code === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeF1Menu();
            return;
          }
          // Любая другая клавиша закрывает подпункт/меню и обрабатывается как обычно.
          closeF1Menu();
        } else {
          const digitMatch = /^(Digit|Numpad)([123])$/.exec(event.code);
          if (digitMatch && !event.altKey && !isMod) {
            event.preventDefault();
            event.stopPropagation();
            if (event.repeat) return;
            selectF1Target(digitMatch[2] as '1' | '2' | '3');
            return;
          }
          if (event.code === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeF1Menu();
            return;
          }
          // Любая другая клавиша отменяет выбор цели и обрабатывается как обычно.
          closeF1Menu();
        }
      }

      // Ctrl+F4 — в режиме спецификации закрыть активный открытый файл спеки,
      // в остальных контекстах — активную вкладку редактора.
      if (isCloseEditorTabShortcut(event)) {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        const workspace = useWorkspaceStore.getState();
        if (workspace.activePanel === 'tasks' && workspace.tasksMainView === 'spec') {
          const specState = useSpecStore.getState();
          const activePath = specState.selectedPath;
          if (activePath && specState.openFiles.includes(activePath)) {
            void specState.closeFile(activePath);
            return;
          }
        }
        void closeActiveEditorTab();
        return;
      }

      // Alt+←/→ в объединённом сайдбаре «Задачи и спецификация» и в SpecPicker
      // переключает режимы «Всё / Спека / Задачи».
      if (
        event.altKey &&
        !isMod &&
        !event.shiftKey &&
        !event.getModifierState('AltGraph') &&
        (event.code === 'ArrowLeft' ||
          event.code === 'ArrowRight' ||
          event.key === 'ArrowLeft' ||
          event.key === 'ArrowRight')
      ) {
        const activeElement = document.activeElement as HTMLElement | null;
        if (activeElement?.closest('[data-spec-picker-root="true"]')) {
          // Событие обрабатывает сам SpecPicker.
          return;
        }
        if (
          useWorkspaceStore.getState().activePanel === 'ai' &&
          activeElement?.closest('[data-ai-sessions-panel="true"]')
        ) {
          // Событие обрабатывает сама панель «AI-сессии».
          return;
        }
        const sidebarElement = activeElement?.closest<HTMLElement>(
          '[data-tasks-spec-sidebar="true"]',
        );
        if (
          useWorkspaceStore.getState().activePanel === 'tasks' &&
          sidebarElement
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          const direction =
            event.code === 'ArrowRight' || event.key === 'ArrowRight' ? 'next' : 'prev';
          // Контейнер сайдбара не перемонтируется — удерживаем на нём фокус,
          // пока панели режимов меняются местами, чтобы следующее нажатие
          // Alt+←/→ снова попало в обработчик.
          sidebarElement.focus({ preventScroll: true });
          useWorkspaceStore.getState().cycleTasksSidebarView(direction);
          focusTasksSidebarList();
          return;
        }
        // Вне сайдбара и SpecPicker в режиме просмотра спецификации Alt+←/→
        // переключает активный открытый файл спецификации по кругу.
        const workspace = useWorkspaceStore.getState();
        if (workspace.activePanel === 'tasks' && workspace.tasksMainView === 'spec') {
          const specState = useSpecStore.getState();
          if (specState.openFiles.length > 0) {
            event.preventDefault();
            event.stopPropagation();
            if (event.repeat) return;
            const direction =
              event.code === 'ArrowRight' || event.key === 'ArrowRight' ? 'next' : 'prev';
            void specState.switchFile(direction).then((switched) => {
              if (switched) useSpecStore.getState().requestEditorFocus();
            });
            return;
          }
        }
      }

      // Alt+←/→ — переключение открытых вкладок редактора (навигация по файлам).
      const tabDirection = getEditorTabNavigationShortcut(event);
      if (tabDirection) {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        switchEditorTab(tabDirection);
        return;
      }

      // Ctrl+Shift+Alt+←/→ — изменить ширину левой панели (обзорщик спецификации
      // или сайдбар активной панели), как в JetBrains. В фокусе редактора
      // ←/→ по-прежнему переходят по Git-изменениям.
      const resizeDirection = getPanelResizeShortcut(event);
      if (resizeDirection) {
        event.preventDefault();
        event.stopPropagation();
        const activeElement = document.activeElement as HTMLElement | null;
        const editorFocused = Boolean(activeElement?.closest('.monaco-editor'));
        if (!editorFocused) {
          const workspace = useWorkspaceStore.getState();
          const specRoot = document.querySelector<HTMLElement>(
            '[data-spec-picker-root="true"]',
          );
          const inSpec = Boolean(
            activeElement?.closest('[data-spec-picker-root="true"]'),
          );
          const inSidebarList = Boolean(
            activeElement?.closest(
              '[data-session-list="true"], [data-commit-file-list="true"], [data-git-history-list="true"], [role="tree"][aria-label="Файлы проекта"], [data-tasks-list="true"]',
            ),
          );
          const target: 'spec' | 'sidebar' | null = inSpec
            ? 'spec'
            : inSidebarList
              ? workspace.sidebarVisible
                ? 'sidebar'
                : null
              : specRoot && workspace.activePanel === 'ai' && workspace.sidebarVisible
                ? 'spec'
                : workspace.sidebarVisible
                  ? 'sidebar'
                  : null;
          if (target) {
            const delta =
              resizeDirection === 'grow' ? PANEL_WIDTH_STEP : -PANEL_WIDTH_STEP;
            if (target === 'spec') {
              workspace.adjustSpecPickerWidth(delta);
            } else {
              workspace.adjustSidebarWidth(workspace.activePanel, delta);
            }
            return;
          }
        }
        if (event.repeat) return;
        const direction = resizeDirection === 'grow' ? 'next' : 'prev';
        window.dispatchEvent(
          new CustomEvent('dev-brain:git-change', { detail: { direction } }),
        );
        return;
      }

      // Ctrl+Shift+Alt+↑/↓: в открытом AI-чате — переход по шагам harness
      // (рассуждения/действия), вне чата — переход по Git-изменениям активного файла.
      const harnessStepDirection = getHarnessStepShortcut(event);
      if (harnessStepDirection) {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        const activeElement = document.activeElement as HTMLElement | null;
        const workspace = useWorkspaceStore.getState();
        const sessions = useSessionsStore.getState();
        const aiChatOpen =
          workspace.activePanel === 'ai' &&
          Boolean(sessions.activeSessionId) &&
          !activeElement?.closest('.monaco-editor');
        if (aiChatOpen) {
          window.dispatchEvent(
            new CustomEvent(HARNESS_STEP_EVENT, {
              detail: { direction: harnessStepDirection },
            }),
          );
        } else {
          window.dispatchEvent(
            new CustomEvent('dev-brain:git-change', {
              detail: { direction: harnessStepDirection },
            }),
          );
        }
        return;
      }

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
        focusCommitFileList();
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
        void sessions.create(projectId).then((created) => {
          if (!created) requestSessionContentFocus();
        });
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

      // Alt+D/E/P/N — переключить статус во множественном фильтре задач,
      // Alt+T (режим «Задачи») — перейти к сортировке и раскрыть список.
      const taskStatusShortcut = getTaskStatusFilterShortcut(event);
      const tasksSortShortcut = isTasksSortShortcut(event);
      if (taskStatusShortcut || tasksSortShortcut) {
        const workspace = useWorkspaceStore.getState();
        const target = event.target as HTMLElement | null;
        const activeElement = document.activeElement as HTMLElement | null;
        const editableSelector =
          'input, textarea, select, [contenteditable="true"], [contenteditable=""], .monaco-editor, [data-tasks-speed-search="true"]';
        const blocked =
          Boolean(target?.closest(editableSelector)) ||
          Boolean(activeElement?.closest(editableSelector)) ||
          f1PendingRef.current ||
          Boolean(
            document.querySelector(
              '[aria-modal="true"], [role="dialog"], [role="menu"], [data-tasks-context-menu="true"], [data-session-context-menu="true"], [data-help-menu="true"], [data-f1-menu="true"], [data-tasks-sort-list="true"]',
            ),
          );
        const tasksPanelActive =
          workspace.activePanel === 'tasks' &&
          workspace.sidebarVisible &&
          workspace.tasksSidebarView !== 'spec' &&
          Boolean(document.querySelector('[data-tasks-panel="true"]'));
        if (!blocked && tasksPanelActive) {
          if (taskStatusShortcut) {
            event.preventDefault();
            event.stopPropagation();
            if (event.repeat) return;
            useTasksStore.getState().toggleStatusFilter(taskStatusShortcut);
            return;
          }
          if (
            tasksSortShortcut &&
            workspace.tasksSidebarView === 'tasks' &&
            Boolean(document.querySelector('[data-tasks-sort-trigger="true"]'))
          ) {
            event.preventDefault();
            event.stopPropagation();
            if (event.repeat) return;
            window.dispatchEvent(new CustomEvent(TASKS_SORT_OPEN_EVENT));
          }
        }
        return;
      }

      if (!event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.code === 'Digit1') {
        event.preventDefault();
        if (event.repeat) return;
        const workspace = useWorkspaceStore.getState();
        const tree = document.querySelector<HTMLElement>(
          '[role="tree"][aria-label="Файлы проекта"]',
        );
        if (
          workspace.activePanel === 'explorer' &&
          workspace.sidebarVisible &&
          tree &&
          tree.contains(document.activeElement)
        ) {
          workspace.togglePanel('explorer');
          return;
        }
        workspace.setPanel('explorer');
        const focusTree = () => {
          document
            .querySelector<HTMLElement>('[role="tree"][aria-label="Файлы проекта"]')
            ?.focus({ preventScroll: true });
        };
        window.requestAnimationFrame(() => {
          focusTree();
          window.requestAnimationFrame(focusTree);
        });
      } else if (event.code === 'Digit2') {
        event.preventDefault();
        if (event.repeat) return;
        const workspace = useWorkspaceStore.getState();
        const list = document.querySelector<HTMLElement>('[data-session-list="true"]');
        if (
          workspace.activePanel === 'ai' &&
          workspace.sidebarVisible &&
          list &&
          list.contains(document.activeElement)
        ) {
          workspace.togglePanel('ai');
          return;
        }
        workspace.setPanel('ai');
        const focusList = () => {
          document
            .querySelector<HTMLElement>('[data-session-list="true"]')
            ?.focus({ preventScroll: true });
        };
        window.requestAnimationFrame(() => {
          focusList();
          window.requestAnimationFrame(focusList);
        });
      } else if (event.code === 'Digit3') {
        event.preventDefault();
        if (event.repeat) return;
        if (!useProjectsStore.getState().activeProjectId) return;
        const workspace = useWorkspaceStore.getState();
        const sidebar = document.querySelector<HTMLElement>('[data-tasks-spec-sidebar="true"]');
        if (
          workspace.activePanel === 'tasks' &&
          workspace.sidebarVisible &&
          sidebar &&
          sidebar.contains(document.activeElement)
        ) {
          workspace.togglePanel('tasks');
          return;
        }
        workspace.setPanel('tasks');
        const focusList = () => {
          document
            .querySelector<HTMLElement>('[data-tasks-list="true"]')
            ?.focus({ preventScroll: true });
        };
        window.requestAnimationFrame(() => {
          focusList();
          window.requestAnimationFrame(focusList);
        });
      } else if (event.code === 'Digit9') {
        event.preventDefault();
        if (event.repeat) return;
        if (!useProjectsStore.getState().activeProjectId) return;
        const workspace = useWorkspaceStore.getState();
        const list = document.querySelector<HTMLElement>('[data-git-history-list="true"]');
        if (
          workspace.activePanel === 'history' &&
          workspace.sidebarVisible &&
          list &&
          list.contains(document.activeElement)
        ) {
          workspace.togglePanel('history');
          return;
        }
        workspace.setPanel('history');
        focusGitHistoryList();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    closeF1Menu,
    openF1Menu,
    selectF1Target,
    selectF1SubmenuTarget,
    copyRelativePath,
    f1SubmenuOpen,
  ]);

  const panelButtonClass = (active: boolean) =>
    `relative flex h-11 w-11 items-center justify-center rounded-lg transition ${
      active
        ? 'bg-white/10 text-white'
        : 'text-slate-400 hover:bg-white/5 hover:text-slate-100'
    }`;

  return (
    <div
      ref={workspaceRootRef}
      data-workspace-root="true"
      className="flex h-full overflow-hidden bg-[#1e1f22] text-slate-200"
    >
      <EditorWorkspaceBridge />
      <CloseUnsavedConfirmDialog />
      <LanguageSettingsDialog />
      <SystemFilesDialog />
      <RuntimeConfirmDialog />
      <RuntimeApplyOverlay />
      <RuntimeErrorNotice />
      <EnvironmentNotice />
      <RunNotificationToastHost />
      <OpenCodeAuthDialogHost />
      <GitRollbackConfirmDialog />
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
          {attentionSessionsCount > 0 && (
            <span
              data-sessions-attention-badge="true"
              data-sessions-unread-badge="true"
              title={`AI-сессий, требующих внимания: ${attentionSessionsCount}`}
              aria-label={`AI-сессий, требующих внимания: ${attentionSessionsCount}`}
              className="absolute right-0.5 top-0.5 min-w-4 rounded-full bg-blue-600 px-1 text-center text-[10px] font-semibold leading-4 text-white"
            >
              {attentionSessionsCount}
            </span>
          )}
        </button>

        <button
          type="button"
          title={
            activeProjectId
              ? 'Задачи и спецификация (Alt+3)'
              : 'Задачи и спецификация (Alt+3) — сначала откройте проект'
          }
          aria-label="Задачи и спецификация"
          aria-pressed={activePanel === 'tasks' && sidebarVisible}
          disabled={!activeProjectId}
          onClick={() => togglePanel('tasks')}
          className={`${panelButtonClass(activePanel === 'tasks' && sidebarVisible)} disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-slate-400`}
        >
          {activePanel === 'tasks' && sidebarVisible && (
            <span className="absolute left-[-2px] top-1/2 h-6 w-0.5 -translate-y-1/2 rounded-r bg-blue-400" />
          )}
          <ListTodo size={20} />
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
              focusCommitFileList();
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

        <button
          type="button"
          title={
            activeProjectId
              ? 'История Git (Alt+9)'
              : 'История Git (Alt+9) — сначала откройте проект'
          }
          aria-label="История Git"
          aria-pressed={historyModeOpen}
          disabled={!activeProjectId}
          onClick={() => {
            if (!activeProjectId) return;
            const workspace = useWorkspaceStore.getState();
            const wasOpen =
              workspace.activePanel === 'history' && workspace.sidebarVisible;
            workspace.togglePanel('history');
            if (wasOpen) {
              useGitHistoryStore.getState().closeHistory();
            } else {
              useGitHistoryStore.getState().openHistory(activeProjectId);
              focusGitHistoryList();
            }
          }}
          className={`${panelButtonClass(historyModeOpen)} disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-slate-400`}
        >
          {historyModeOpen && (
            <span className="absolute left-[-2px] top-1/2 h-6 w-0.5 -translate-y-1/2 rounded-r bg-blue-400" />
          )}
          <History size={20} />
        </button>

        <div className="mt-auto flex flex-col items-center gap-1">
          <HelpMenu />
          <button
            type="button"
            data-language-settings-trigger="true"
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
        <aside
          data-workspace-sidebar="true"
          style={{ width: sidebarWidths[activePanel] }}
          className="flex shrink-0 flex-col border-r border-black/40 bg-[#2b2d30]"
        >
          {activePanel === 'explorer' ? (
            <ProjectExplorer />
          ) : activePanel === 'ai' ? (
            <AiSessionsPanel />
          ) : activePanel === 'tasks' ? (
            <div
              data-tasks-spec-sidebar="true"
              data-tasks-sidebar-view={tasksSidebarView}
              tabIndex={-1}
              className="flex h-full min-h-0 flex-col outline-none"
            >
              <SpecViewSwitcher
                value={tasksSidebarView}
                onChange={(view) => {
                  setTasksSidebarView(view);
                  focusTasksSidebarList();
                }}
                modeAttribute="data-tasks-sidebar-view-mode"
                ariaLabel="Вид объединённой панели"
                className="border-b border-black/30 bg-[#26282c] px-1.5 py-1"
              />
              <div className="min-h-0 flex-1 overflow-hidden">
                <TasksPanel />
              </div>
            </div>
          ) : activePanel === 'history' ? (
            <GitHistoryPanel />
          ) : (
            <CommitChangesPanel />
          )}
        </aside>
      )}

      <main data-workspace-main="true" className="min-w-0 flex-1 overflow-hidden">
        <Outlet />
      </main>

      {f1MenuOpen && (
        <div
          data-f1-menu="true"
          className="fixed left-1/2 top-24 z-[120] w-80 -translate-x-1/2 rounded-lg border border-slate-700 bg-[#2b2d30] p-1.5 shadow-2xl"
          onMouseDown={(event) => event.preventDefault()}
        >
          <div className="px-2 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
            Alt+F1 — Перейти к…
          </div>
          <button
            type="button"
            data-f1-menu-item="1"
            aria-haspopup="menu"
            aria-expanded={f1SubmenuOpen}
            onClick={() => selectF1Target('1')}
            className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs transition hover:bg-white/10 hover:text-white ${
              f1SubmenuOpen ? 'bg-white/10 text-white' : 'text-slate-200'
            }`}
          >
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border border-slate-600 bg-[#1e1f22] font-mono text-[10px] text-slate-300">
              1
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium">Перейти к активному файлу</span>
              <span className="block text-[10px] text-slate-500">
                Выбрать цель: Project View или Задачи и спецификация
              </span>
            </span>
            <span className="shrink-0 text-slate-500">›</span>
          </button>
          {f1SubmenuOpen && (
            <div
              data-f1-submenu="true"
              role="menu"
              aria-label="Цель перехода"
              className="mb-1 ml-4 mt-0.5 flex flex-col gap-0.5 border-l border-slate-700 pl-1.5"
            >
              <button
                type="button"
                role="menuitem"
                data-f1-submenu-target="project"
                onClick={() => selectF1SubmenuTarget('project')}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-slate-200 transition hover:bg-white/10 hover:text-white"
              >
                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border border-slate-600 bg-[#1e1f22] font-mono text-[10px] text-slate-300">
                  1
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">Project View (Alt+1)</span>
                  <span className="block text-[10px] text-slate-500">
                    Найти активный файл в дереве проекта
                  </span>
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-f1-submenu-target="tasks"
                onClick={() => selectF1SubmenuTarget('tasks')}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-slate-200 transition hover:bg-white/10 hover:text-white"
              >
                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border border-slate-600 bg-[#1e1f22] font-mono text-[10px] text-slate-300">
                  2
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">Задачи и спецификация (Alt+3)</span>
                  <span className="block text-[10px] text-slate-500">
                    Открыть активный файл .spec/ или .task-manager/
                  </span>
                </span>
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => selectF1Target('2')}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-slate-400 transition hover:bg-white/10 hover:text-slate-200"
          >
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border border-slate-600 bg-[#1e1f22] font-mono text-[10px] text-slate-400">
              2
            </span>
            <span className="min-w-0 flex-1">
              <span className="block">Закладки</span>
              <span className="block text-[10px] text-slate-600">Пока не реализовано</span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => selectF1Target('3')}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-slate-200 transition hover:bg-white/10 hover:text-white"
          >
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border border-slate-600 bg-[#1e1f22] font-mono text-[10px] text-slate-300">
              3
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium">
                Структура файла {outlineOpen ? '(включена)' : '(выключена)'}
              </span>
              <span className="block text-[10px] text-slate-500">Показать или скрыть панель структуры</span>
            </span>
          </button>
        </div>
      )}

      {f1Notice && (
        <div className="fixed bottom-6 left-1/2 z-[130] -translate-x-1/2 rounded-md border border-slate-600 bg-[#2b2d30] px-3 py-1.5 text-xs text-slate-200 shadow-2xl">
          {f1Notice}
        </div>
      )}
    </div>
  );
}
