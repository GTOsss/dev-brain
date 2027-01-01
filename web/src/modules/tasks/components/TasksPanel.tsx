import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  Check,
  FileText,
  ListTodo,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { TASK_STATUSES, type ProjectTask } from '@/shared/types';
import {
  getListNavigationKey,
  getListNavigationTargetIndex,
  type ListNavigationKey,
} from '@/shared/ui/listKeyboard';
import { scrollPreviewWithShiftKey } from '@/shared/ui/previewScroll';
import {
  getTreeFoldAllShortcut,
  TASK_STATUS_FILTER_MNEMONIC_LETTERS,
  TASK_STATUS_FILTER_SHORTCUTS,
  TASKS_CREATE_MENU_OPEN_EVENT,
  TASKS_CREATE_SHORTCUT,
} from '@/shared/ui/shortcuts';
import { AltMnemonicText } from '@/shared/ui/AltMnemonicText';
import { useAltHeld } from '@/shared/ui/useAltHeld';
import { useProjectsStore } from '@/modules/projects/store';
import { useFileTreeStore } from '@/modules/projects/fileTreeStore';
import { useEditorStore } from '@/modules/editor/store';
import { SPEC_REVEAL_EVENT, useSpecStore } from '@/modules/spec';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { openSessionById } from '@/modules/sessions/openSession';
import { useTasksStore } from '../store';
import { filterTasksByStatus } from '../taskView';
import {
  buildSpecTreeRows,
  collectSpecTreeAncestorKeys,
  collectSpecTreeKeys,
  fileRowKey,
  findSpecSearchRowKeys,
  sectionRowKey,
  type SpecTreeRow,
} from '../specTree';
import {
  getSpecCreateBaseSection,
  getSpecCreateInitialName,
  parseSpecDirectoryCreateInput,
  parseSpecFileCreateInput,
  type TasksCreateEntity,
} from '../specCreate';
import { SpecTaskTree } from './SpecTaskTree';
import { TaskDeleteConfirmDialog } from './TaskDeleteConfirmDialog';
import { TasksCreateDialog } from './TasksCreateDialog';
import { TasksCreateMenu } from './TasksCreateMenu';
import { TasksSortControl } from './TasksSortControl';

interface SpeedSearchState {
  query: string;
  matchIndex: number;
}

interface ContextMenuState {
  x: number;
  y: number;
  taskId: string;
}

export function TasksPanel() {
  const activeProjectId = useProjectsStore((state) => state.activeProjectId);
  const tasks = useTasksStore((state) => state.tasks);
  const loading = useTasksStore((state) => state.loading);
  const error = useTasksStore((state) => state.error);
  const sort = useTasksStore((state) => state.sort);
  const statusFilter = useTasksStore((state) => state.statusFilter);
  const selectedTaskId = useTasksStore((state) => state.selectedTaskId);
  const explorerSelectedPath = useFileTreeStore((state) => state.selectedPath);
  const openedFilePath = useFileTreeStore((state) => state.openedFilePath);
  const specPathHint = useTasksStore((state) => state.specPathHint);
  const loadTasks = useTasksStore((state) => state.load);
  const refreshTasks = useTasksStore((state) => state.refresh);
  const createTask = useTasksStore((state) => state.createTask);
  const selectTask = useTasksStore((state) => state.selectTask);
  const changeStatus = useTasksStore((state) => state.changeStatus);
  const deleteTask = useTasksStore((state) => state.deleteTask);
  const setSort = useTasksStore((state) => state.setSort);
  const setStatusFilter = useTasksStore((state) => state.setStatusFilter);
  const toggleStatusFilter = useTasksStore((state) => state.toggleStatusFilter);
  const setSpecPathHint = useTasksStore((state) => state.setSpecPathHint);
  const altHeld = useAltHeld();

  const specSections = useSpecStore((state) => state.sections);
  const specLoading = useSpecStore((state) => state.loading);
  const specError = useSpecStore((state) => state.error);
  const selectedSpecPath = useSpecStore((state) => state.selectedPath);
  const loadSpec = useSpecStore((state) => state.load);
  const refreshSpec = useSpecStore((state) => state.refresh);
  const selectSpecFile = useSpecStore((state) => state.selectFile);
  const sidebarView = useWorkspaceStore((state) => state.tasksSidebarView);
  const tasksMainView = useWorkspaceStore((state) => state.tasksMainView);
  const setTasksMainView = useWorkspaceStore((state) => state.setTasksMainView);
  // «Всё» и «Спека» — дерево `.spec/` (с задачами или только файлы);
  // «Задачи» — плоский список задач с фильтром статуса.
  const treeMode = sidebarView !== 'tasks';

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [cursorKey, setCursorKey] = useState<string | null>(null);
  const [listFocused, setListFocused] = useState(false);
  const [speedSearch, setSpeedSearch] = useState<SpeedSearchState | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [createMenu, setCreateMenu] = useState<{ x: number; y: number } | null>(null);
  const [createDialog, setCreateDialog] = useState<{
    kind: 'spec' | 'directory';
    baseSection: string | null;
  } | null>(null);
  const [createName, setCreateName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<ProjectTask | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const deleteInFlightRef = useRef(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const speedSearchInputRef = useRef<HTMLInputElement | null>(null);
  const plusButtonRef = useRef<HTMLButtonElement | null>(null);
  const createMenuRef = useRef<HTMLDivElement>(null);
  const createInputRef = useRef<HTMLInputElement>(null);
  const speedSearchOpen = speedSearch !== null;

  const focusSidebarList = useCallback(() => {
    window.requestAnimationFrame(() => listRef.current?.focus({ preventScroll: true }));
  }, []);

  const openCreateMenu = useCallback(() => {
    if (!activeProjectId) return;
    const rect = plusButtonRef.current?.getBoundingClientRect();
    const panelRect =
      document
        .querySelector<HTMLElement>('[data-tasks-panel="true"]')
        ?.getBoundingClientRect() ?? null;
    const menuWidth = 240;
    const menuHeight = 140;
    let x: number;
    let y: number;
    if (rect) {
      x = rect.right - menuWidth;
      y = rect.bottom + 2;
    } else if (panelRect) {
      x = panelRect.left + 8;
      y = panelRect.top + 40;
    } else {
      x = 16;
      y = 48;
    }
    setCreateMenu({
      x: Math.max(8, Math.min(x, window.innerWidth - menuWidth - 8)),
      y: Math.max(8, Math.min(y, window.innerHeight - menuHeight - 8)),
    });
  }, [activeProjectId]);

  useEffect(() => {
    const handleOpenRequest = () => openCreateMenu();
    window.addEventListener(TASKS_CREATE_MENU_OPEN_EVENT, handleOpenRequest);
    return () => window.removeEventListener(TASKS_CREATE_MENU_OPEN_EVENT, handleOpenRequest);
  }, [openCreateMenu]);

  useEffect(() => {
    if (!createMenu) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!createMenuRef.current?.contains(event.target as Node)) {
        setCreateMenu(null);
      }
    };
    const handleWindowBlur = () => setCreateMenu(null);
    const handleResize = () => setCreateMenu(null);
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('resize', handleResize);
    };
  }, [createMenu]);

  useEffect(() => {
    setCursorKey(null);
    setCollapsed({});
    setSpeedSearch(null);
    setCreateMenu(null);
    setSpecPathHint(null);
    void loadTasks(activeProjectId);
    if (activeProjectId) void loadSpec(activeProjectId);
  }, [activeProjectId, loadTasks, loadSpec, setSpecPathHint]);

  useEffect(() => () => setSpecPathHint(null), [setSpecPathHint]);

  useEffect(() => {
    setSpeedSearch(null);
  }, [sidebarView]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void useFileTreeStore.getState().refreshGitStatus();
      const state = useEditorStore.getState();
      const activeTab = state.tabs.find((tab) => tab.uri === state.activeUri);
      if (activeTab && state.dirty[activeTab.uri]) return;
      void refreshTasks();
    }, 5000);
    const onFocus = () => {
      void useFileTreeStore.getState().refreshGitStatus();
      const state = useEditorStore.getState();
      const activeTab = state.tabs.find((tab) => tab.uri === state.activeUri);
      if (activeTab && state.dirty[activeTab.uri]) return;
      void refreshTasks();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshTasks, activeProjectId]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setContextMenu(null);
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!speedSearchOpen) return;
    const input = speedSearchInputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    const length = input.value.length;
    input.setSelectionRange(length, length);
  }, [speedSearchOpen]);

  const filteredTasks = useMemo(
    () => filterTasksByStatus(tasks, statusFilter),
    [tasks, statusFilter],
  );

  const searchQueryRaw = speedSearch?.query ?? '';
  const searchActive = searchQueryRaw.trim().length > 0;

  /** Полные строки без свёрнутых узлов — по ним ищем совпадения и раскрываем путь к ним. */
  const fullRows = useMemo<SpecTreeRow[]>(
    () =>
      buildSpecTreeRows({
        sections: specSections,
        tasks: filteredTasks,
        view: sidebarView,
        sort,
      }),
    [specSections, filteredTasks, sidebarView, sort],
  );

  const rows = useMemo<SpecTreeRow[]>(
    () =>
      buildSpecTreeRows({
        sections: specSections,
        tasks: filteredTasks,
        view: sidebarView,
        isCollapsed: (key) => Boolean(collapsed[key]),
        sort,
      }),
    [sidebarView, filteredTasks, specSections, collapsed, sort],
  );

  const searchMatchKeys = useMemo(
    () => findSpecSearchRowKeys(fullRows, searchQueryRaw),
    [fullRows, searchQueryRaw],
  );
  const fullRowByKey = useMemo(
    () => new Map(fullRows.map((row) => [row.key, row])),
    [fullRows],
  );
  const fullRowIndexByKey = useMemo(
    () => new Map(fullRows.map((row, index) => [row.key, index])),
    [fullRows],
  );
  const activeSpeedSearchIndex =
    searchActive && searchMatchKeys.length > 0
      ? Math.min(Math.max(0, speedSearch?.matchIndex ?? 0), searchMatchKeys.length - 1)
      : -1;

  useEffect(() => {
    setCursorKey((previous) => {
      if (previous && rows.some((row) => row.key === previous)) return previous;
      return rows[0]?.key ?? null;
    });
  }, [rows]);

  useEffect(() => {
    if (!selectedTaskId) return;
    const row = rows.find(
      (item): item is Extract<SpecTreeRow, { kind: 'task' }> =>
        item.kind === 'task' && item.task.id === selectedTaskId,
    );
    if (row) setCursorKey(row.key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTaskId]);

  // Переход к файлу спецификации (чип карточки задачи, Alt+F1 → задачи и спецификация):
  // раскрываем его раздел в дереве и ставим курсор на строку файла.
  useEffect(() => {
    const handleReveal = (event: Event) => {
      const detail = (event as CustomEvent<{ relativePath?: string }>).detail;
      const relativePath = detail?.relativePath;
      if (!relativePath) return;
      const key = fileRowKey(relativePath);
      if (!fullRowByKey.has(key)) return;
      const ancestors = collectSpecTreeAncestorKeys(fullRows, key);
      setCollapsed((previous) => {
        let changed = false;
        const next = { ...previous };
        for (const ancestor of ancestors) {
          if (next[ancestor]) {
            delete next[ancestor];
            changed = true;
          }
        }
        return changed ? next : previous;
      });
      setCursorKey(key);
    };
    window.addEventListener(SPEC_REVEAL_EVENT, handleReveal);
    return () => window.removeEventListener(SPEC_REVEAL_EVENT, handleReveal);
  }, [fullRows, fullRowByKey]);

  useEffect(() => {
    if (!treeMode) {
      setSpecPathHint(null);
      return;
    }
    const row = rows.find((item) => item.key === cursorKey);
    if (row?.kind === 'section') setSpecPathHint(row.section.name);
    else if (row?.kind === 'file') setSpecPathHint(row.file.relativePath);
    else setSpecPathHint(null);
  }, [treeMode, cursorKey, rows, setSpecPathHint]);

  const currentRow = cursorKey ? rows.find((row) => row.key === cursorKey) ?? null : null;
  const cursorRollbackAttrs: Record<string, string> = {};
  if (currentRow?.kind === 'task') {
    cursorRollbackAttrs['data-tasks-cursor-path'] = currentRow.task.path;
    cursorRollbackAttrs['data-tasks-cursor-kind'] = 'file';
  } else if (currentRow?.kind === 'file') {
    cursorRollbackAttrs['data-tasks-cursor-path'] = `.spec/${currentRow.file.relativePath}`;
    cursorRollbackAttrs['data-tasks-cursor-kind'] = 'file';
  } else if (currentRow?.kind === 'section') {
    cursorRollbackAttrs['data-tasks-cursor-path'] = `.spec/${currentRow.section.name}`;
    cursorRollbackAttrs['data-tasks-cursor-kind'] = 'directory';
  }

  const collapseAllTree = () => {
    setCollapsed(
      Object.fromEntries(collectSpecTreeKeys(specSections).map((key) => [key, true])),
    );
  };

  const expandAllTree = () => setCollapsed({});

  const toggleNode = (nodeKey: string) => {
    setCollapsed((previous) => ({ ...previous, [nodeKey]: !previous[nodeKey] }));
  };

  const openSpecFile = (relativePath: string, focusEditor = false) => {
    // Открыта либо задача, либо спецификация: выбор файла спеки снимает выбор задачи.
    void selectTask(null);
    setTasksMainView('spec');
    void selectSpecFile(relativePath);
    if (focusEditor) useSpecStore.getState().requestEditorFocus();
  };

  const activateRow = (row: SpecTreeRow | null) => {
    if (!row) return;
    if (row.kind === 'task') {
      void selectTask(row.task.id);
      return;
    }
    if (row.kind === 'section') toggleNode(row.key);
    else if (row.kind === 'file') {
      openSpecFile(row.file.relativePath);
      if (row.hasChildren) toggleNode(row.key);
    } else toggleNode(row.key);
  };

  const openTaskForEditing = async (task: ProjectTask) => {
    await selectTask(task.id);
    const editor = useEditorStore.getState();
    const activeTab = editor.tabs.find((tab) => tab.uri === editor.activeUri);
    // Если файл уже был открыт в редакторе, всё равно возвращаем фокус в него.
    if (activeTab?.relativePath === task.path) {
      editor.requestFocus(task.path);
    }
  };

  /** Enter: открыть текущую задачу/спеку для редактирования и перевести фокус в редактор. */
  const openRowForEditing = (row: SpecTreeRow | null): boolean => {
    if (!row) return false;
    if (row.kind === 'task') {
      void openTaskForEditing(row.task);
      return true;
    }
    if (row.kind === 'file') {
      openSpecFile(row.file.relativePath, true);
      return true;
    }
    // Разделы и группа «Без привязки» по Enter не сворачиваются — для этого ←/→.
    return false;
  };

  /** Esc: вернуть фокус в последнюю активную область редактирования (на её курсор). */
  const focusEditingArea = () => {
    if (useWorkspaceStore.getState().tasksMainView === 'spec') {
      useSpecStore.getState().requestEditorFocus();
      return;
    }
    const editor = useEditorStore.getState();
    const activeTab = editor.tabs.find((tab) => tab.uri === editor.activeUri);
    if (activeTab) editor.requestFocus();
  };

  const requestDelete = (task: ProjectTask) => {
    setPendingDelete(task);
  };

  const confirmPendingDelete = async () => {
    const task = pendingDelete;
    if (!task || deleteBusy || deleteInFlightRef.current) return;
    deleteInFlightRef.current = true;
    setDeleteBusy(true);
    try {
      await deleteTask(task.id);
    } finally {
      deleteInFlightRef.current = false;
      setDeleteBusy(false);
      setPendingDelete(null);
    }
  };

  const moveCursor = (key: ListNavigationKey) => {
    if (rows.length === 0) return;
    const currentIndex = cursorKey ? rows.findIndex((row) => row.key === cursorKey) : -1;
    const nextIndex = getListNavigationTargetIndex({
      key,
      currentIndex,
      itemCount: rows.length,
      container: listRef.current,
      referenceRow: cursorKey ? rowRefs.current.get(cursorKey) : null,
    });
    const next = rows[nextIndex];
    if (next) setCursorKey(next.key);
  };

  const closeSpeedSearch = (refocusList = true) => {
    setSpeedSearch(null);
    if (refocusList) {
      window.requestAnimationFrame(() => listRef.current?.focus({ preventScroll: true }));
    }
  };

  const revealSearchMatch = (key: string) => {
    const ancestors = collectSpecTreeAncestorKeys(fullRows, key);
    if (ancestors.length === 0) return;
    setCollapsed((previous) => {
      let changed = false;
      const next = { ...previous };
      for (const ancestor of ancestors) {
        if (next[ancestor]) {
          delete next[ancestor];
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  };

  const jumpToSearchMatch = (matchKeys: string[], matchIndex: number) => {
    const key = matchKeys[matchIndex];
    if (!key) return;
    revealSearchMatch(key);
    setCursorKey(key);
  };

  const startSpeedSearch = (initialKey: string) => {
    const matchKeys = findSpecSearchRowKeys(fullRows, initialKey);
    let matchIndex = 0;
    const currentIndex = cursorKey ? fullRowIndexByKey.get(cursorKey) ?? -1 : -1;
    if (currentIndex >= 0) {
      const currentMatch = cursorKey ? matchKeys.indexOf(cursorKey) : -1;
      if (currentMatch >= 0) {
        matchIndex = currentMatch;
      } else {
        const after = matchKeys.findIndex(
          (key) => (fullRowIndexByKey.get(key) ?? -1) > currentIndex,
        );
        matchIndex = after >= 0 ? after : 0;
      }
    }
    setSpeedSearch({ query: initialKey, matchIndex });
    jumpToSearchMatch(matchKeys, matchIndex);
  };

  const updateSpeedSearchQuery = (value: string) => {
    const matchKeys = findSpecSearchRowKeys(fullRows, value);
    const currentMatch = cursorKey ? matchKeys.indexOf(cursorKey) : -1;
    const matchIndex = currentMatch >= 0 ? currentMatch : 0;
    setSpeedSearch({ query: value, matchIndex });
    jumpToSearchMatch(matchKeys, matchIndex);
  };

  const moveSpeedSearch = (delta: number) => {
    if (!speedSearch) return;
    const matchKeys = findSpecSearchRowKeys(fullRows, speedSearch.query);
    if (matchKeys.length === 0) return;
    const base = Math.min(Math.max(0, speedSearch.matchIndex), matchKeys.length - 1);
    const matchIndex = (base + delta + matchKeys.length) % matchKeys.length;
    setSpeedSearch({ ...speedSearch, matchIndex });
    jumpToSearchMatch(matchKeys, matchIndex);
  };

  const handleListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (
      scrollPreviewWithShiftKey(
        event,
        document.querySelector<HTMLElement>('[data-spec-preview-scroll="true"]'),
      )
    ) {
      return;
    }
    const key = event.key;
    const currentIndex = cursorKey ? rows.findIndex((row) => row.key === cursorKey) : -1;

    if (key === 'F5') {
      event.preventDefault();
      event.stopPropagation();
      void useFileTreeStore.getState().refreshGitStatus();
      void refreshTasks();
      if (treeMode) void refreshSpec();
      return;
    }

    const treeFold = getTreeFoldAllShortcut(event.nativeEvent);
    if (treeFold) {
      event.preventDefault();
      event.stopPropagation();
      if (treeMode) {
        if (treeFold === 'expand-all') expandAllTree();
        else collapseAllTree();
      }
      return;
    }

    const navigationKey = getListNavigationKey(key);
    if (navigationKey) {
      event.preventDefault();
      moveCursor(navigationKey);
      return;
    }

    const rowAt = (index: number) => (index >= 0 && index < rows.length ? rows[index] : null);
    if (key === 'ArrowRight' && treeMode) {
      if (!currentRow) return;
      event.preventDefault();
      if (
        currentRow.kind === 'section' ||
        currentRow.kind === 'file' ||
        currentRow.kind === 'unbound'
      ) {
        const expandable = currentRow.kind !== 'file' || currentRow.hasChildren;
        if (!currentRow.expanded) {
          if (expandable) toggleNode(currentRow.key);
          return;
        }
        const nextRow = rowAt(currentIndex + 1);
        if (nextRow && nextRow.parentKey === currentRow.key) setCursorKey(nextRow.key);
      }
      return;
    }

    if (key === 'ArrowLeft' && treeMode) {
      if (!currentRow) return;
      event.preventDefault();
      if (
        currentRow.kind === 'section' ||
        currentRow.kind === 'file' ||
        currentRow.kind === 'unbound'
      ) {
        const expandable = currentRow.kind !== 'file' || currentRow.hasChildren;
        if (currentRow.expanded && expandable) {
          toggleNode(currentRow.key);
          return;
        }
      }
      if (!currentRow.parentKey) return;
      const parentRow = rows.find((row) => row.key === currentRow.parentKey);
      if (parentRow) setCursorKey(parentRow.key);
      return;
    }

    if (key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      focusEditingArea();
      return;
    }

    if (key === 'Enter') {
      if (!currentRow) return;
      event.preventDefault();
      event.stopPropagation();
      const focusesEditor = openRowForEditing(currentRow);
      if (speedSearchOpen) closeSpeedSearch(!focusesEditor);
      return;
    }

    if (key === ' ') {
      if (!currentRow) return;
      event.preventDefault();
      event.stopPropagation();
      if (currentRow.kind === 'task') {
        void changeStatus(currentRow.task.id).catch(() => undefined);
      } else {
        activateRow(currentRow);
      }
      return;
    }

    if (key === 'Delete') {
      const task = currentRow?.kind === 'task' ? currentRow.task : null;
      const target = task ?? tasks.find((item) => item.id === selectedTaskId) ?? null;
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      requestDelete(target);
      return;
    }

    if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      startSpeedSearch(key);
    }
  };

  const handleSpeedSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveSpeedSearch(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveSpeedSearch(-1);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const matchKey =
        activeSpeedSearchIndex >= 0 ? searchMatchKeys[activeSpeedSearchIndex] : null;
      const targetRow = matchKey
        ? fullRowByKey.get(matchKey) ?? null
        : searchActive
          ? null
          : currentRow;
      if (!targetRow) return;
      const focusesEditor = openRowForEditing(targetRow);
      closeSpeedSearch(!focusesEditor);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSpeedSearch();
    }
  };

  const handleRootKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (
      scrollPreviewWithShiftKey(
        event,
        document.querySelector<HTMLElement>('[data-spec-preview-scroll="true"]'),
      )
    ) {
      return;
    }
    const treeFold = getTreeFoldAllShortcut(event.nativeEvent);
    if (treeFold && treeMode) {
      event.preventDefault();
      event.stopPropagation();
      if (treeFold === 'expand-all') expandAllTree();
      else collapseAllTree();
      return;
    }
    if (event.key === 'F5') {
      event.preventDefault();
      event.stopPropagation();
      void useFileTreeStore.getState().refreshGitStatus();
      void refreshTasks();
      if (treeMode) void refreshSpec();
    }
  };

  /** Путь узла `.spec/` под курсором дерева (для привязки задачи и предзаполнения диалога). */
  const currentSpecPathHint = (): string | null => {
    if (!treeMode || !currentRow) return null;
    if (currentRow.kind === 'section') return currentRow.section.name;
    if (currentRow.kind === 'file') return currentRow.file.relativePath;
    return null;
  };

  const handleCreateTask = () => {
    const hint = currentSpecPathHint() ?? (treeMode ? specPathHint : null);
    const spec = treeMode && hint ? [hint] : undefined;
    void createTask(spec ? { spec } : undefined).catch(() => undefined);
  };

  const handleCreateMenuSelect = (entity: TasksCreateEntity) => {
    setCreateMenu(null);
    if (!activeProjectId) return;
    if (entity === 'task') {
      handleCreateTask();
      return;
    }
    const hint = currentSpecPathHint();
    setCreateDialog({
      kind: entity,
      baseSection: entity === 'spec' ? getSpecCreateBaseSection(hint) : null,
    });
    setCreateName(getSpecCreateInitialName(entity, hint));
    setCreateError(null);
  };

  const closeCreateDialog = () => {
    if (creating) return;
    setCreateDialog(null);
    setCreateName('');
    setCreateError(null);
    focusSidebarList();
  };

  const submitCreateDialog = async () => {
    if (!createDialog || creating || !activeProjectId) return;
    if (createDialog.kind === 'spec') {
      const parsed = parseSpecFileCreateInput(createName, createDialog.baseSection);
      if (!parsed.ok) {
        setCreateError(parsed.error);
        return;
      }
      setCreating(true);
      setCreateError(null);
      try {
        if (useFileTreeStore.getState().projectId !== activeProjectId) {
          useFileTreeStore.getState().init(activeProjectId);
        }
        await useFileTreeStore.getState().createEntry(parsed.projectPath, 'file');
        await useSpecStore.getState().load(activeProjectId, { force: true });
        if (useProjectsStore.getState().activeProjectId !== activeProjectId) return;
        const sectionKey = sectionRowKey(parsed.section);
        setCollapsed((previous) => {
          if (!previous[sectionKey]) return previous;
          const next = { ...previous };
          delete next[sectionKey];
          return next;
        });
        setCursorKey(fileRowKey(parsed.relativePath));
        openSpecFile(parsed.relativePath, true);
        void useFileTreeStore.getState().refreshGitStatus();
        setCreateDialog(null);
        setCreateName('');
        setCreateError(null);
      } catch (error) {
        setCreateError(
          error instanceof Error ? error.message : 'Не удалось создать файл спецификации',
        );
      } finally {
        setCreating(false);
      }
      return;
    }

    const parsed = parseSpecDirectoryCreateInput(createName);
    if (!parsed.ok) {
      setCreateError(parsed.error);
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      if (useFileTreeStore.getState().projectId !== activeProjectId) {
        useFileTreeStore.getState().init(activeProjectId);
      }
      const createdPath = await useFileTreeStore
        .getState()
        .createEntry(parsed.projectPath, 'directory');
      useFileTreeStore.getState().expandDirectory(createdPath);
      await useSpecStore.getState().load(activeProjectId, { force: true });
      if (useProjectsStore.getState().activeProjectId !== activeProjectId) return;
      useSpecStore.getState().setSectionExpanded(parsed.name, true);
      const sectionKey = sectionRowKey(parsed.name);
      setCollapsed((previous) => {
        if (!previous[sectionKey]) return previous;
        const next = { ...previous };
        delete next[sectionKey];
        return next;
      });
      setCursorKey(sectionKey);
      void useFileTreeStore.getState().refreshGitStatus();
      setCreateDialog(null);
      setCreateName('');
      setCreateError(null);
      focusSidebarList();
    } catch (error) {
      setCreateError(
        error instanceof Error ? error.message : 'Не удалось создать директорию спецификации',
      );
    } finally {
      setCreating(false);
    }
  };

  const handleRowClick = (row: SpecTreeRow, _event: ReactMouseEvent<HTMLDivElement>) => {
    listRef.current?.focus({ preventScroll: true });
    setCursorKey(row.key);
    if (row.kind === 'task') {
      void selectTask(row.task.id);
    } else if (row.kind === 'file') {
      openSpecFile(row.file.relativePath);
      if (row.hasChildren) toggleNode(row.key);
    } else {
      toggleNode(row.key);
    }
  };

  const handleRowContextMenu = (
    row: SpecTreeRow,
    event: ReactMouseEvent<HTMLDivElement>,
  ) => {
    if (row.kind !== 'task') return;
    event.preventDefault();
    setCursorKey(row.key);
    setContextMenu({
      x: Math.min(event.clientX, window.innerWidth - 180),
      y: Math.min(event.clientY, window.innerHeight - 100),
      taskId: row.task.id,
    });
  };

  const isRowSelected = (row: SpecTreeRow): boolean => {
    if (row.kind === 'task') {
      return tasksMainView === 'tasks' && selectedTaskId === row.task.id;
    }
    if (row.kind === 'file') {
      return tasksMainView === 'spec' && selectedSpecPath === row.file.relativePath;
    }
    return false;
  };

  const emptyMessage =
    sidebarView === 'spec'
      ? specSections.length === 0
        ? 'В проекте нет папки spec со спецификацией. Нажмите Alt+Insert, чтобы создать директорию или спеку.'
        : 'Спецификация пуста. Нажмите Alt+Insert, чтобы создать спеку.'
      : tasks.length === 0
        ? 'Задач пока нет. Нажмите Alt+Insert, чтобы создать задачу, спеку или директорию.'
        : 'Нет задач с этим статусом.';
  const visibleError = sidebarView === 'spec' ? specError : error;
  const specFileCount = specSections.reduce(
    (count, section) => count + section.files.length,
    0,
  );
  const searchPlaceholder =
    sidebarView === 'spec'
      ? 'Поиск по спецификации…'
      : sidebarView === 'tasks'
        ? 'Поиск по задачам…'
        : 'Поиск по спецификации и задачам…';

  return (
    <div
      data-tasks-panel="true"
      className="flex h-full min-h-0 flex-col bg-[#2b2d30]"
      onKeyDown={handleRootKeyDown}
    >
      <div className="flex shrink-0 items-center gap-1.5 border-b border-black/30 px-2.5 py-2">
        {sidebarView === 'spec' ? (
          <FileText size={14} className="shrink-0 text-blue-400" />
        ) : (
          <ListTodo size={14} className="shrink-0 text-blue-400" />
        )}
        <span className="min-w-0 flex-1 truncate text-xs font-semibold uppercase tracking-wide text-slate-200">
          {sidebarView === 'spec' ? 'Спецификация' : 'Задачи'}
        </span>
        <span className="shrink-0 rounded bg-white/5 px-1.5 text-[10px] tabular-nums text-slate-400">
          {sidebarView === 'spec' ? specFileCount : filteredTasks.length}
        </span>
        <button
          ref={plusButtonRef}
          type="button"
          title={`Создать… (${TASKS_CREATE_SHORTCUT})`}
          aria-label="Создать задачу, спеку или директорию"
          aria-haspopup="menu"
          aria-expanded={createMenu !== null}
          disabled={!activeProjectId}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={() => {
            if (!activeProjectId) return;
            if (createMenu) setCreateMenu(null);
            else openCreateMenu();
          }}
          className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-slate-400"
        >
          <Plus size={14} />
        </button>
        <button
          type="button"
          title="Обновить (F5)"
          aria-label={sidebarView === 'spec' ? 'Обновить спецификацию' : 'Обновить задачи'}
          onClick={() => {
            void useFileTreeStore.getState().refreshGitStatus();
            void refreshTasks();
            if (treeMode) void refreshSpec();
          }}
          className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
        >
          <RefreshCw size={13} />
        </button>
      </div>

      {sidebarView !== 'spec' && (
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-black/20 px-2 py-1.5">
          <div className="flex flex-wrap items-center overflow-hidden rounded border border-slate-700 bg-[#1e1f22]">
            <button
              type="button"
              data-task-status-filter="all"
              title="Все задачи"
              aria-pressed={statusFilter.length === 0}
              onClick={() => setStatusFilter([])}
              className={`px-1.5 py-1 text-[11px] transition ${
                statusFilter.length === 0
                  ? 'bg-blue-600/25 text-blue-200'
                  : 'text-slate-400 hover:bg-white/5 hover:text-slate-200'
              }`}
            >
              Все
            </button>
            {TASK_STATUSES.map((status) => {
              const active = statusFilter.includes(status);
              return (
                <button
                  key={status}
                  type="button"
                  data-task-status-filter={status}
                  title={`${status} (${TASK_STATUS_FILTER_SHORTCUTS[status]})`}
                  aria-pressed={active}
                  onClick={() => toggleStatusFilter(status)}
                  className={`px-1.5 py-1 text-[11px] transition ${
                    active
                      ? 'bg-blue-600/25 text-blue-200'
                      : 'text-slate-400 hover:bg-white/5 hover:text-slate-200'
                  }`}
                >
                  <AltMnemonicText
                    text={status}
                    mnemonic={TASK_STATUS_FILTER_MNEMONIC_LETTERS[status]}
                    show={altHeld}
                  />
                </button>
              );
            })}
          </div>
          {!treeMode && (
            <TasksSortControl sort={sort} onSelect={setSort} altHeld={altHeld} />
          )}
        </div>
      )}

      {visibleError && (
        <div className="shrink-0 border-b border-red-500/30 bg-red-950/30 px-2.5 py-1.5 text-[11px] text-red-300">
          {visibleError}
        </div>
      )}

      <SpecTaskTree
        rows={rows}
        variant="full"
        listRef={listRef}
        rowRefs={rowRefs}
        cursorKey={cursorKey}
        listFocused={listFocused}
        searchOpen={speedSearchOpen}
        searchQuery={searchActive ? speedSearch?.query ?? '' : ''}
        isRowSelected={isRowSelected}
        explorerSelectedPath={explorerSelectedPath}
        openedFilePath={openedFilePath}
        onRowClick={handleRowClick}
        onRowContextMenu={handleRowContextMenu}
        onTaskToggleStatus={(task) => {
          void changeStatus(task.id).catch(() => undefined);
        }}
        onTaskOpenSession={(task) => {
          const sessionId =
            (task.status === 'in-progress' ? task.executingSession?.id : null) ??
            task.worktreeDone?.sessionId;
          if (sessionId) openSessionById(sessionId);
        }}
        onFocus={() => setListFocused(true)}
        onBlur={() => {
          setListFocused(false);
          setSpecPathHint(null);
        }}
        onKeyDown={handleListKeyDown}
        listDataProps={{ 'data-tasks-list': 'true', ...cursorRollbackAttrs }}
        ariaLabel="Список задач"
        loading={
          sidebarView === 'spec'
            ? specLoading && specSections.length === 0
            : loading && tasks.length === 0
        }
        loadingMessage={
          sidebarView === 'spec' ? 'Загрузка спецификации…' : 'Загрузка задач…'
        }
        emptyMessage={emptyMessage}
      />

      {speedSearchOpen && (
        <div
          data-tasks-speed-search="true"
          className="flex shrink-0 items-center gap-1.5 border-t border-blue-500/60 bg-[#2b2d30] px-2 py-1.5"
        >
          <Search size={12} className="shrink-0 text-blue-400" />
          <input
            ref={speedSearchInputRef}
            value={speedSearch.query}
            onChange={(event) => updateSpeedSearchQuery(event.target.value)}
            onKeyDown={handleSpeedSearchKeyDown}
            onBlur={(event) => {
              const next = event.relatedTarget as HTMLElement | null;
              if (!next || !next.closest('[data-tasks-speed-search="true"]')) {
                setSpeedSearch(null);
              }
            }}
            placeholder={searchPlaceholder}
            className="min-w-0 flex-1 bg-transparent text-xs text-slate-100 outline-none placeholder:text-slate-500"
          />
          <span className="shrink-0 text-[10px] tabular-nums text-slate-500">
            {searchQueryRaw.trim()
              ? searchMatchKeys.length > 0
                ? `${activeSpeedSearchIndex + 1}/${searchMatchKeys.length}`
                : 'нет'
              : ''}
          </span>
          <button
            type="button"
            title="Закрыть поиск (Esc)"
            aria-label="Закрыть поиск"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => closeSpeedSearch()}
            className="rounded p-0.5 text-slate-500 transition hover:bg-white/10 hover:text-white"
          >
            <X size={12} />
          </button>
        </div>
      )}

      <div
        title="Alt+Insert — меню создания (директория/спека/задача), Space — статус, Enter — открыть в редакторе, ←/→ — свернуть/развернуть, Esc — вернуться в редактор, Delete — удалить, F5 — обновить, Ctrl± — раскрыть/свернуть всё, Ctrl+Alt+Z — откатить изменения выбранного узла/файла, Alt+D/E/P/N — переключить статусы фильтра, Alt+T — сортировка (режим «Задачи»)"
        className="shrink-0 truncate border-t border-black/20 px-2.5 py-1 text-[10px] text-slate-500"
      >
        Alt+Insert — создать… · Enter — открыть · ←/→ — свернуть · Esc — в редактор
      </div>

      {contextMenu && (() => {
        const task = tasks.find((item) => item.id === contextMenu.taskId) ?? null;
        if (!task) return null;
        return (
          <div
            data-tasks-context-menu="true"
            role="menu"
            className="fixed z-[140] w-44 rounded-lg border border-slate-700 bg-[#2b2d30] p-1 shadow-2xl"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            {([
              { status: 'draft' as const, label: 'draft', title: 'Перевести в статус draft' },
              { status: 'ready' as const, label: 'ready', title: 'Перевести в статус ready' },
              { status: 'done' as const, label: 'done', title: 'Перевести в статус done' },
            ] as const)
              .filter((item) => item.status !== task.status)
              .map((item) => (
                <button
                  key={item.status}
                  type="button"
                  role="menuitem"
                  title={item.title}
                  onClick={() => {
                    setContextMenu(null);
                    void changeStatus(task.id, item.status).catch(() => undefined);
                  }}
                  className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-slate-200 transition hover:bg-white/10"
                >
                  <Check size={12} />
                  {item.label}
                </button>
              ))}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setContextMenu(null);
                requestDelete(task);
              }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-red-300 transition hover:bg-red-500/10"
            >
              <Trash2 size={12} />
              Удалить
            </button>
          </div>
        );
      })()}

      {createMenu && activeProjectId && (
        <TasksCreateMenu
          x={createMenu.x}
          y={createMenu.y}
          menuRef={createMenuRef}
          onSelect={handleCreateMenuSelect}
          onEscape={() => {
            setCreateMenu(null);
            focusSidebarList();
          }}
        />
      )}

      {createDialog && activeProjectId && (
        <TasksCreateDialog
          kind={createDialog.kind}
          name={createName}
          error={createError}
          busy={creating}
          inputRef={createInputRef}
          onChange={(value) => {
            setCreateName(value);
            if (createError) setCreateError(null);
          }}
          onSubmit={() => void submitCreateDialog()}
          onClose={closeCreateDialog}
        />
      )}

      {pendingDelete && (
        <TaskDeleteConfirmDialog
          task={pendingDelete}
          busy={deleteBusy}
          onCancel={() => {
            if (deleteBusy) return;
            setPendingDelete(null);
          }}
          onConfirm={() => void confirmPendingDelete()}
        />
      )}
    </div>
  );
}
