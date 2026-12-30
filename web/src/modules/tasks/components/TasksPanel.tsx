import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  Inbox,
  ListTodo,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ProjectSpecFile,
  ProjectSpecSection,
  ProjectTask,
} from '@/shared/types';
import { formatSpecDisplayName, formatSpecPath } from '@/shared/specPaths';
import { getListPageStep, getPageTargetIndex } from '@/shared/ui/listKeyboard';
import { getTreeFoldAllShortcut } from '@/shared/ui/shortcuts';
import { useProjectsStore } from '@/modules/projects/store';
import { useEditorStore } from '@/modules/editor/store';
import {
  resolveSpecLink,
  useSpecStore,
} from '@/modules/spec';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { useTasksStore } from '../store';
import {
  compareTasksByPriority,
  filterTasksByStatus,
  priorityToneClass,
  sortTasks,
  type TaskSort,
  type TaskStatusFilter,
} from '../taskView';

interface SpeedSearchState {
  query: string;
}

type SidebarRow =
  | { kind: 'section'; key: string; section: ProjectSpecSection; expanded: boolean; count: number }
  | {
      kind: 'file';
      key: string;
      section: ProjectSpecSection;
      file: ProjectSpecFile;
      expanded: boolean;
      hasChildren: boolean;
      count: number;
    }
  | { kind: 'unbound'; key: string; expanded: boolean; count: number }
  | { kind: 'task'; key: string; task: ProjectTask; depth: number };

interface ContextMenuState {
  x: number;
  y: number;
  taskId: string;
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const needle = query.trim();
  if (!needle) return <>{text}</>;
  const index = text.toLowerCase().indexOf(needle.toLowerCase());
  if (index === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <span className="rounded-sm bg-blue-500/50 text-white">
        {text.slice(index, index + needle.length)}
      </span>
      {text.slice(index + needle.length)}
    </>
  );
}

function TaskCheckbox({
  status,
  onToggle,
}: {
  status: ProjectTask['status'];
  onToggle: () => void;
}) {
  const done = status === 'done';
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={done}
      title={done ? 'Вернуть в todo (Space)' : 'Отметить done (Space)'}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border transition ${
        done
          ? 'border-emerald-400/70 bg-emerald-500/30 text-emerald-200'
          : 'border-slate-500 text-transparent hover:border-blue-400 hover:bg-blue-500/20'
      }`}
    >
      <Check size={10} />
    </button>
  );
}

function groupTreeTasks(
  tasks: ProjectTask[],
  sections: ProjectSpecSection[],
): {
  sectionTasks: Map<string, ProjectTask[]>;
  fileTasks: Map<string, ProjectTask[]>;
  unboundTasks: ProjectTask[];
} {
  const sectionTasks = new Map<string, ProjectTask[]>();
  const fileTasks = new Map<string, ProjectTask[]>();
  const unboundTasks: ProjectTask[] = [];

  for (const task of tasks) {
    const seen = new Set<string>();
    let matched = false;
    for (const rawPath of task.spec) {
      const link = resolveSpecLink(sections, rawPath);
      if (!link) continue;
      const linkKey = `${link.kind}:${link.relativePath}`;
      if (seen.has(linkKey)) continue;
      seen.add(linkKey);
      matched = true;
      if (link.kind === 'section') {
        const list = sectionTasks.get(link.section.name) ?? [];
        list.push(task);
        sectionTasks.set(link.section.name, list);
      } else {
        const list = fileTasks.get(link.file.relativePath) ?? [];
        list.push(task);
        fileTasks.set(link.file.relativePath, list);
      }
    }
    if (!matched) unboundTasks.push(task);
  }

  for (const list of sectionTasks.values()) list.sort(compareTasksByPriority);
  for (const list of fileTasks.values()) list.sort(compareTasksByPriority);
  unboundTasks.sort(compareTasksByPriority);
  return { sectionTasks, fileTasks, unboundTasks };
}

export function TasksPanel() {
  const activeProjectId = useProjectsStore((state) => state.activeProjectId);
  const tasks = useTasksStore((state) => state.tasks);
  const loading = useTasksStore((state) => state.loading);
  const error = useTasksStore((state) => state.error);
  const sort = useTasksStore((state) => state.sort);
  const statusFilter = useTasksStore((state) => state.statusFilter);
  const selectedTaskId = useTasksStore((state) => state.selectedTaskId);
  const specPathHint = useTasksStore((state) => state.specPathHint);
  const loadTasks = useTasksStore((state) => state.load);
  const refreshTasks = useTasksStore((state) => state.refresh);
  const createTask = useTasksStore((state) => state.createTask);
  const selectTask = useTasksStore((state) => state.selectTask);
  const changeStatus = useTasksStore((state) => state.changeStatus);
  const deleteTask = useTasksStore((state) => state.deleteTask);
  const setSort = useTasksStore((state) => state.setSort);
  const setStatusFilter = useTasksStore((state) => state.setStatusFilter);
  const setSpecPathHint = useTasksStore((state) => state.setSpecPathHint);

  const specSections = useSpecStore((state) => state.sections);
  const selectedSpecPath = useSpecStore((state) => state.selectedPath);
  const loadSpec = useSpecStore((state) => state.load);
  const refreshSpec = useSpecStore((state) => state.refresh);
  const selectSpecFile = useSpecStore((state) => state.selectFile);
  const sidebarView = useWorkspaceStore((state) => state.tasksSidebarView);
  const tasksMainView = useWorkspaceStore((state) => state.tasksMainView);
  const setTasksMainView = useWorkspaceStore((state) => state.setTasksMainView);
  // Режим «Всё» — единое дерево `.spec/` с задачами; «Задачи» — плоский список.
  const treeMode = sidebarView === 'all';

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [cursorKey, setCursorKey] = useState<string | null>(null);
  const [listFocused, setListFocused] = useState(false);
  const [speedSearch, setSpeedSearch] = useState<SpeedSearchState | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const speedSearchInputRef = useRef<HTMLInputElement | null>(null);
  const speedSearchOpen = speedSearch !== null;

  useEffect(() => {
    setCursorKey(null);
    setCollapsed({});
    setSpeedSearch(null);
    setSpecPathHint(null);
    void loadTasks(activeProjectId);
    if (activeProjectId) void loadSpec(activeProjectId);
  }, [activeProjectId, loadTasks, loadSpec, setSpecPathHint]);

  useEffect(() => () => setSpecPathHint(null), [setSpecPathHint]);

  useEffect(() => {
    setSpeedSearch(null);
  }, [treeMode]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const state = useEditorStore.getState();
      const activeTab = state.tabs.find((tab) => tab.uri === state.activeUri);
      if (activeTab && state.dirty[activeTab.uri]) return;
      void refreshTasks();
    }, 5000);
    const onFocus = () => {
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
  const searchNeedle = searchQueryRaw.trim().toLowerCase();
  const searchActive = searchNeedle.length > 0;

  const matchedTasks = useMemo(() => {
    if (!searchActive) return filteredTasks;
    return filteredTasks.filter((task) => {
      const haystack = `${task.title} ${task.id} ${task.spec.join(' ')}`.toLowerCase();
      return haystack.includes(searchNeedle);
    });
  }, [filteredTasks, searchActive, searchNeedle]);

  const treeData = useMemo(
    () => groupTreeTasks(matchedTasks, specSections),
    [matchedTasks, specSections],
  );

  const treeNodeKeys = useMemo(() => {
    const keys: string[] = [];
    for (const section of specSections) {
      keys.push(`section:${section.name}`);
      for (const file of section.files) keys.push(`file:${file.relativePath}`);
    }
    keys.push('unbound');
    return keys;
  }, [specSections]);

  const rows = useMemo<SidebarRow[]>(() => {
    if (!treeMode) {
      const sorted = sortTasks(matchedTasks, sort);
      return sorted.map((task) => ({
        kind: 'task' as const,
        key: `list:${task.id}`,
        task,
        depth: 0,
      }));
    }

    const result: SidebarRow[] = [];
    const isOpen = (key: string) => searchActive || !collapsed[key];
    for (const section of specSections) {
      const fileLists = section.files.map((file) => ({
        file,
        list: treeData.fileTasks.get(file.relativePath) ?? [],
      }));
      const subtreeIds = new Set<string>();
      for (const task of treeData.sectionTasks.get(section.name) ?? []) subtreeIds.add(task.id);
      for (const item of fileLists) {
        for (const task of item.list) subtreeIds.add(task.id);
      }
      const sectionCount = subtreeIds.size;
      if (searchActive && sectionCount === 0) continue;
      const sectionKey = `section:${section.name}`;
      const sectionExpanded = isOpen(sectionKey);
      result.push({
        kind: 'section',
        key: sectionKey,
        section,
        expanded: sectionExpanded,
        count: sectionCount,
      });
      if (!sectionExpanded) continue;
      for (const task of treeData.sectionTasks.get(section.name) ?? []) {
        result.push({
          kind: 'task',
          key: `task:section:${section.name}:${task.id}`,
          task,
          depth: 1,
        });
      }
      for (const { file, list } of fileLists) {
        if (searchActive && list.length === 0) continue;
        const fileKey = `file:${file.relativePath}`;
        const fileExpanded = list.length > 0 && isOpen(fileKey);
        result.push({
          kind: 'file',
          key: fileKey,
          section,
          file,
          expanded: fileExpanded,
          hasChildren: list.length > 0,
          count: list.length,
        });
        if (fileExpanded) {
          for (const task of list) {
            result.push({
              kind: 'task',
              key: `task:file:${file.relativePath}:${task.id}`,
              task,
              depth: 2,
            });
          }
        }
      }
    }

    const unbound = treeData.unboundTasks;
    if (unbound.length > 0) {
      const unboundKey = 'unbound';
      const unboundExpanded = isOpen(unboundKey);
      result.push({
        kind: 'unbound',
        key: unboundKey,
        expanded: unboundExpanded,
        count: unbound.length,
      });
      if (unboundExpanded) {
        for (const task of unbound) {
          result.push({
            kind: 'task',
            key: `task:unbound:${task.id}`,
            task,
            depth: 1,
          });
        }
      }
    }
    return result;
  }, [treeMode, matchedTasks, sort, specSections, treeData, collapsed, searchActive]);

  useEffect(() => {
    setCursorKey((previous) => {
      if (previous && rows.some((row) => row.key === previous)) return previous;
      return rows[0]?.key ?? null;
    });
  }, [rows]);

  useEffect(() => {
    if (!selectedTaskId) return;
    const row = rows.find(
      (item): item is Extract<SidebarRow, { kind: 'task' }> =>
        item.kind === 'task' && item.task.id === selectedTaskId,
    );
    if (row) setCursorKey(row.key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTaskId]);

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

  useEffect(() => {
    if (!cursorKey) return;
    rowRefs.current.get(cursorKey)?.scrollIntoView({ block: 'nearest' });
  }, [cursorKey, rows]);

  const collapseAllTree = () => {
    const next: Record<string, boolean> = {};
    for (const key of treeNodeKeys) next[key] = true;
    setCollapsed(next);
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

  const activateRow = (row: SidebarRow | null) => {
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
  const openRowForEditing = (row: SidebarRow | null): boolean => {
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
    if (!window.confirm(`Удалить задачу «${task.title}»?`)) return;
    void deleteTask(task.id).catch(() => undefined);
  };

  const moveCursor = (key: string, mode: 'down' | 'up' | 'pageDown' | 'pageUp' | 'home' | 'end') => {
    if (rows.length === 0) return;
    const currentIndex = cursorKey ? rows.findIndex((row) => row.key === cursorKey) : -1;
    let nextIndex = 0;
    if (mode === 'home') nextIndex = 0;
    else if (mode === 'end') nextIndex = rows.length - 1;
    else if (mode === 'pageDown' || mode === 'pageUp') {
      const referenceRow = cursorKey ? rowRefs.current.get(cursorKey) : null;
      const pageStep = getListPageStep(listRef.current, referenceRow ?? null);
      nextIndex = getPageTargetIndex(
        mode === 'pageDown' ? 'down' : 'up',
        currentIndex,
        rows.length,
        pageStep,
      );
    } else if (currentIndex < 0) {
      nextIndex = mode === 'down' ? 0 : rows.length - 1;
    } else {
      const delta = mode === 'down' ? 1 : -1;
      nextIndex = Math.min(rows.length - 1, Math.max(0, currentIndex + delta));
    }
    const next = rows[nextIndex];
    if (next) setCursorKey(next.key);
  };

  const closeSpeedSearch = (refocusList = true) => {
    setSpeedSearch(null);
    if (refocusList) {
      window.requestAnimationFrame(() => listRef.current?.focus({ preventScroll: true }));
    }
  };

  const scrollPreviewWithShiftKey = (event: ReactKeyboardEvent<HTMLElement>): boolean => {
    if (!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
    const key = event.key;
    if (
      key !== 'ArrowUp' &&
      key !== 'ArrowDown' &&
      key !== 'ArrowLeft' &&
      key !== 'ArrowRight' &&
      key !== 'PageUp' &&
      key !== 'PageDown'
    ) {
      return false;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea')) return false;
    const scroller = document.querySelector<HTMLElement>('[data-spec-preview-scroll="true"]');
    if (!scroller) return false;
    event.preventDefault();
    event.stopPropagation();
    const lineStep = 48;
    const pageStep = Math.max(120, Math.round(scroller.clientHeight * 0.85));
    switch (key) {
      case 'ArrowUp':
        scroller.scrollTop -= lineStep;
        break;
      case 'ArrowDown':
        scroller.scrollTop += lineStep;
        break;
      case 'ArrowLeft':
        scroller.scrollLeft -= lineStep;
        break;
      case 'ArrowRight':
        scroller.scrollLeft += lineStep;
        break;
      case 'PageUp':
        scroller.scrollTop -= pageStep;
        break;
      case 'PageDown':
        scroller.scrollTop += pageStep;
        break;
    }
    return true;
  };

  const handleListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (scrollPreviewWithShiftKey(event)) return;
    const key = event.key;
    const currentIndex = cursorKey ? rows.findIndex((row) => row.key === cursorKey) : -1;

    if (key === 'F5') {
      event.preventDefault();
      event.stopPropagation();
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

    if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'PageDown' || key === 'PageUp' || key === 'Home' || key === 'End') {
      event.preventDefault();
      const mode =
        key === 'ArrowDown'
          ? 'down'
          : key === 'ArrowUp'
            ? 'up'
            : key === 'PageDown'
              ? 'pageDown'
              : key === 'PageUp'
                ? 'pageUp'
                : key === 'Home'
                  ? 'home'
                  : 'end';
      moveCursor(key, mode);
      return;
    }

    if (key === 'ArrowRight' && treeMode) {
      if (!currentRow) return;
      event.preventDefault();
      if (currentRow.kind === 'section' || currentRow.kind === 'file' || currentRow.kind === 'unbound') {
        if (!currentRow.expanded) {
          toggleNode(currentRow.key);
          return;
        }
        const nextRow = rows[currentIndex + 1];
        if (nextRow) setCursorKey(nextRow.key);
      }
      return;
    }

    if (key === 'ArrowLeft' && treeMode) {
      if (!currentRow) return;
      event.preventDefault();
      if (currentRow.kind === 'section' || currentRow.kind === 'file' || currentRow.kind === 'unbound') {
        if (currentRow.expanded) {
          toggleNode(currentRow.key);
          return;
        }
      }
      if (currentIndex <= 0) return;
      const currentDepth =
        currentRow.kind === 'task' ? currentRow.depth : currentRow.kind === 'file' ? 1 : 0;
      let parentIndex = currentIndex - 1;
      while (parentIndex >= 0) {
        const candidate = rows[parentIndex];
        const candidateDepth =
          candidate.kind === 'task' ? candidate.depth : candidate.kind === 'file' ? 1 : 0;
        if (candidateDepth < currentDepth) {
          setCursorKey(candidate.key);
          return;
        }
        parentIndex -= 1;
      }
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
      setSpeedSearch({ query: key });
    }
  };

  const handleSpeedSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveCursor('down', 'down');
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveCursor('up', 'up');
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const focusesEditor = openRowForEditing(currentRow);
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
    if (scrollPreviewWithShiftKey(event)) return;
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
      void refreshTasks();
      if (treeMode) void refreshSpec();
    }
  };

  const handleCreate = () => {
    const spec = treeMode && specPathHint ? [specPathHint] : undefined;
    void createTask(spec ? { spec } : undefined).catch(() => undefined);
  };

  const query = speedSearch?.query ?? '';
  const displaySearchQuery = searchActive ? query : '';
  const listActive = listFocused || speedSearchOpen;

  return (
    <div
      data-tasks-panel="true"
      className="flex h-full min-h-0 flex-col bg-[#2b2d30]"
      onKeyDown={handleRootKeyDown}
    >
      <div className="flex shrink-0 items-center gap-1.5 border-b border-black/30 px-2.5 py-2">
        <ListTodo size={14} className="shrink-0 text-blue-400" />
        <span className="min-w-0 flex-1 truncate text-xs font-semibold uppercase tracking-wide text-slate-200">
          Задачи
        </span>
        <span className="shrink-0 rounded bg-white/5 px-1.5 text-[10px] tabular-nums text-slate-400">
          {filteredTasks.length}
        </span>
        <button
          type="button"
          title="Создать задачу (Shift+Insert)"
          aria-label="Создать задачу"
          onClick={handleCreate}
          className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
        >
          <Plus size={14} />
        </button>
        <button
          type="button"
          title="Обновить (F5)"
          aria-label="Обновить задачи"
          onClick={() => {
            void refreshTasks();
            if (treeMode) void refreshSpec();
          }}
          className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
        >
          <RefreshCw size={13} />
        </button>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-black/20 px-2 py-1.5">
        <div className="flex items-center overflow-hidden rounded border border-slate-700 bg-[#1e1f22]">
          {([
            { value: 'all' as TaskStatusFilter, label: 'Все' },
            { value: 'todo' as TaskStatusFilter, label: 'Todo' },
            { value: 'done' as TaskStatusFilter, label: 'Done' },
          ]).map((item) => {
            const active = statusFilter === item.value;
            return (
              <button
                key={item.value}
                type="button"
                aria-pressed={active}
                onClick={() => setStatusFilter(item.value)}
                className={`px-1.5 py-1 text-[11px] transition ${
                  active
                    ? 'bg-blue-600/25 text-blue-200'
                    : 'text-slate-400 hover:bg-white/5 hover:text-slate-200'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
        {!treeMode && (
          <select
            title="Сортировка задач"
            aria-label="Сортировка задач"
            value={sort}
            onChange={(event) => setSort(event.target.value as TaskSort)}
            className="ml-auto rounded border border-slate-700 bg-[#1e1f22] px-1 py-1 text-[11px] text-slate-300 outline-none"
          >
            <option value="created">По дате</option>
            <option value="priority">По приоритету</option>
          </select>
        )}
      </div>

      {error && (
        <div className="shrink-0 border-b border-red-500/30 bg-red-950/30 px-2.5 py-1.5 text-[11px] text-red-300">
          {error}
        </div>
      )}

      <div
        ref={listRef}
        data-tasks-list="true"
        role="tree"
        aria-label="Список задач"
        tabIndex={0}
        onFocus={() => setListFocused(true)}
        onBlur={() => {
          setListFocused(false);
          setSpecPathHint(null);
        }}
        onKeyDown={handleListKeyDown}
        className={`min-h-0 flex-1 overflow-y-auto p-1.5 outline-none ${
          listFocused ? 'ring-1 ring-inset ring-blue-500/40' : ''
        }`}
      >
        {loading && tasks.length === 0 ? (
          <div className="flex items-center gap-2 px-2 py-3 text-xs text-slate-400">
            <Loader2 size={13} className="animate-spin" />
            Загрузка задач…
          </div>
        ) : rows.length === 0 ? (
          <div className="px-2 py-3 text-xs leading-relaxed text-slate-400">
            {searchActive
              ? 'Ничего не найдено'
              : tasks.length === 0
                ? 'Задач пока нет. Нажмите Shift+Insert, чтобы создать первую.'
                : 'Нет задач с этим статусом.'}
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            {rows.map((row) => {
              const isCursor = row.key === cursorKey;
              const cursorActive = isCursor && listActive;
              const cursorDimmed = isCursor && !listActive;

              if (row.kind === 'section') {
                const label = formatSpecDisplayName(row.section.name) || row.section.name;
                return (
                  <div
                    key={row.key}
                    ref={(node) => {
                      if (node) rowRefs.current.set(row.key, node);
                      else rowRefs.current.delete(row.key);
                    }}
                    role="treeitem"
                    aria-expanded={row.expanded}
                    data-tasks-cursor={isCursor ? 'true' : undefined}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      listRef.current?.focus({ preventScroll: true });
                      setCursorKey(row.key);
                      toggleNode(row.key);
                    }}
                    className={`flex cursor-pointer select-none items-center gap-1.5 rounded px-1.5 py-1 text-[12px] transition ${
                      cursorActive
                        ? 'bg-[#2e436e] text-white ring-1 ring-inset ring-blue-400/70'
                        : cursorDimmed
                          ? 'bg-[#393b40] text-slate-100'
                          : 'text-slate-200 hover:bg-white/5'
                    }`}
                  >
                    {row.expanded ? (
                      <ChevronDown size={12} className="shrink-0 text-slate-400" />
                    ) : (
                      <ChevronRight size={12} className="shrink-0 text-slate-400" />
                    )}
                    {row.expanded ? (
                      <FolderOpen size={13} className="shrink-0 text-blue-400" />
                    ) : (
                      <Folder size={13} className="shrink-0 text-blue-400" />
                    )}
                    <span className="min-w-0 flex-1 truncate font-semibold">{label}</span>
                    {row.count > 0 && (
                      <span className="shrink-0 rounded bg-white/5 px-1 text-[10px] tabular-nums text-slate-400">
                        {row.count}
                      </span>
                    )}
                  </div>
                );
              }

              if (row.kind === 'file') {
                const isSelectedSpec =
                  tasksMainView === 'spec' && row.file.relativePath === selectedSpecPath;
                return (
                  <div
                    key={row.key}
                    ref={(node) => {
                      if (node) rowRefs.current.set(row.key, node);
                      else rowRefs.current.delete(row.key);
                    }}
                    role="treeitem"
                    aria-expanded={row.hasChildren ? row.expanded : undefined}
                    aria-selected={isSelectedSpec}
                    title={formatSpecPath(row.file.relativePath)}
                    data-tasks-cursor={isCursor ? 'true' : undefined}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      listRef.current?.focus({ preventScroll: true });
                      setCursorKey(row.key);
                      openSpecFile(row.file.relativePath);
                      if (row.hasChildren) toggleNode(row.key);
                    }}
                    className={`relative flex cursor-pointer select-none items-center gap-1.5 rounded py-1 pl-8 pr-2 text-[12px] transition ${
                      isSelectedSpec
                        ? listActive
                          ? 'bg-[#314d82] text-white'
                          : 'bg-[#393b40] text-slate-100'
                        : cursorActive
                          ? 'bg-[#2e436e] text-white ring-1 ring-inset ring-blue-400/70'
                          : cursorDimmed
                            ? 'bg-[#393b40] text-slate-100'
                            : 'text-slate-300 hover:bg-white/5 hover:text-white'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute left-3 top-0 h-full w-px bg-slate-700/70"
                    />
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute left-3 top-1/2 h-px w-3 bg-slate-700/70"
                    />
                    <span className="flex h-3 w-3 shrink-0 items-center justify-center">
                      {row.hasChildren &&
                        (row.expanded ? (
                          <ChevronDown size={11} className="text-slate-400" />
                        ) : (
                          <ChevronRight size={11} className="text-slate-400" />
                        ))}
                    </span>
                    <FileText size={12} className="shrink-0 text-blue-400/80" />
                    <span className="min-w-0 flex-1 truncate font-medium">
                      <HighlightedText text={row.file.title} query={displaySearchQuery} />
                    </span>
                    {row.count > 0 && (
                      <span className="shrink-0 rounded bg-white/5 px-1 text-[10px] tabular-nums text-slate-400">
                        {row.count}
                      </span>
                    )}
                  </div>
                );
              }

              if (row.kind === 'unbound') {
                return (
                  <div
                    key={row.key}
                    ref={(node) => {
                      if (node) rowRefs.current.set(row.key, node);
                      else rowRefs.current.delete(row.key);
                    }}
                    role="treeitem"
                    aria-expanded={row.expanded}
                    data-tasks-cursor={isCursor ? 'true' : undefined}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      listRef.current?.focus({ preventScroll: true });
                      setCursorKey(row.key);
                      toggleNode(row.key);
                    }}
                    className={`mt-1 flex cursor-pointer select-none items-center gap-1.5 rounded px-1.5 py-1 text-[12px] transition ${
                      cursorActive
                        ? 'bg-[#2e436e] text-white ring-1 ring-inset ring-blue-400/70'
                        : cursorDimmed
                          ? 'bg-[#393b40] text-slate-100'
                          : 'text-slate-200 hover:bg-white/5'
                    }`}
                  >
                    {row.expanded ? (
                      <ChevronDown size={12} className="shrink-0 text-slate-400" />
                    ) : (
                      <ChevronRight size={12} className="shrink-0 text-slate-400" />
                    )}
                    <Inbox size={13} className="shrink-0 text-slate-400" />
                    <span className="min-w-0 flex-1 truncate font-semibold">Без привязки</span>
                    <span className="shrink-0 rounded bg-white/5 px-1 text-[10px] tabular-nums text-slate-400">
                      {row.count}
                    </span>
                  </div>
                );
              }

              const done = row.task.status === 'done';
              const isSelectedTask =
                tasksMainView === 'tasks' && selectedTaskId === row.task.id;
              const indent = row.depth === 0 ? 4 : row.depth === 1 ? 32 : 56;
              return (
                <div
                  key={row.key}
                  ref={(node) => {
                    if (node) rowRefs.current.set(row.key, node);
                    else rowRefs.current.delete(row.key);
                  }}
                  role="treeitem"
                  data-task-row="true"
                  data-task-id={row.task.id}
                  data-task-selected={isSelectedTask ? 'true' : undefined}
                  data-tasks-cursor={isCursor ? 'true' : undefined}
                  title={`${row.task.title}\n${row.task.path}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    listRef.current?.focus({ preventScroll: true });
                    setCursorKey(row.key);
                    void selectTask(row.task.id);
                  }}
                  onContextMenu={(event: ReactMouseEvent<HTMLDivElement>) => {
                    event.preventDefault();
                    setCursorKey(row.key);
                    setContextMenu({
                      x: Math.min(event.clientX, window.innerWidth - 180),
                      y: Math.min(event.clientY, window.innerHeight - 100),
                      taskId: row.task.id,
                    });
                  }}
                  style={{ paddingLeft: indent }}
                  className={`relative flex cursor-pointer select-none items-center gap-1.5 rounded py-1 pr-2 text-[12px] transition ${
                    isSelectedTask
                      ? listActive
                        ? 'bg-[#314d82] text-white'
                        : 'bg-[#393b40] text-slate-100'
                      : cursorActive
                        ? 'bg-[#2e436e] text-white'
                        : cursorDimmed
                          ? 'bg-[#393b40] text-slate-100'
                          : 'text-slate-300 hover:bg-white/5 hover:text-white'
                  } ${cursorActive ? 'ring-1 ring-inset ring-blue-400/70' : ''}`}
                >
                  {row.depth > 0 && (
                    <>
                      <span
                        aria-hidden="true"
                        className={`pointer-events-none absolute top-0 h-full w-px bg-slate-700/70 ${
                          row.depth === 1 ? 'left-3' : 'left-[38px]'
                        }`}
                      />
                      <span
                        aria-hidden="true"
                        className={`pointer-events-none absolute top-1/2 h-px bg-slate-700/70 ${
                          row.depth === 1 ? 'left-3 w-3' : 'left-[38px] w-3'
                        }`}
                      />
                    </>
                  )}
                  <TaskCheckbox
                    status={row.task.status}
                    onToggle={() => {
                      void changeStatus(row.task.id).catch(() => undefined);
                    }}
                  />
                  <span
                    className={`shrink-0 rounded border px-1 text-[10px] font-semibold tabular-nums ${priorityToneClass(
                      row.task.priority,
                    )}`}
                    title={`Приоритет ${row.task.priority} из 10`}
                  >
                    {row.task.priority}
                  </span>
                  <span
                    className={`min-w-0 flex-1 truncate ${
                      done ? 'text-slate-500 line-through' : ''
                    }`}
                  >
                    <HighlightedText
                      text={row.task.title || row.task.id}
                      query={displaySearchQuery}
                    />
                  </span>
                  {row.task.spec.length > 0 && (
                    <span
                      title={`Связана со спецификацией: ${row.task.spec
                        .map((item) => formatSpecPath(item))
                        .join(', ')}`}
                      className="shrink-0 rounded bg-blue-500/10 px-1 text-[10px] tabular-nums text-blue-300"
                    >
                      {row.task.spec.length}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {speedSearchOpen && (
        <div
          data-tasks-speed-search="true"
          className="flex shrink-0 items-center gap-1.5 border-t border-blue-500/60 bg-[#2b2d30] px-2 py-1.5"
        >
          <Search size={12} className="shrink-0 text-blue-400" />
          <input
            ref={speedSearchInputRef}
            value={speedSearch.query}
            onChange={(event) => setSpeedSearch({ query: event.target.value })}
            onKeyDown={handleSpeedSearchKeyDown}
            onBlur={(event) => {
              const next = event.relatedTarget as HTMLElement | null;
              if (!next || !next.closest('[data-tasks-speed-search="true"]')) {
                setSpeedSearch(null);
              }
            }}
            placeholder="Поиск по задачам…"
            className="min-w-0 flex-1 bg-transparent text-xs text-slate-100 outline-none placeholder:text-slate-500"
          />
          <span className="shrink-0 text-[10px] tabular-nums text-slate-500">
            {searchActive ? `${matchedTasks.length}` : ''}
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
        title="Shift+Insert — создать задачу, Space — статус, Enter — открыть в редакторе, ←/→ — свернуть/развернуть, Esc — вернуться в редактор, Delete — удалить, F5 — обновить, Ctrl± — раскрыть/свернуть всё"
        className="shrink-0 truncate border-t border-black/20 px-2.5 py-1 text-[10px] text-slate-500"
      >
        Shift+Insert — новая · Enter — открыть · ←/→ — свернуть · Esc — в редактор
      </div>

      {contextMenu && (() => {
        const task = tasks.find((item) => item.id === contextMenu.taskId) ?? null;
        if (!task) return null;
        return (
          <div
            className="fixed z-[140] w-44 rounded-lg border border-slate-700 bg-[#2b2d30] p-1 shadow-2xl"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => {
                setContextMenu(null);
                void changeStatus(task.id).catch(() => undefined);
              }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-slate-200 transition hover:bg-white/10"
            >
              <Check size={12} />
              {task.status === 'todo' ? 'Отметить done' : 'Вернуть в todo'}
            </button>
            <button
              type="button"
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
    </div>
  );
}
