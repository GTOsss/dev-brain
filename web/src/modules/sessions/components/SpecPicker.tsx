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
  CornerDownLeft,
  FileText,
  GitBranch,
  ListTodo,
  Loader2,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { api } from '@/shared/api/client';
import type {
  ProjectFileContent,
  ProjectSpecFile,
  ProjectTask,
} from '@/shared/types';
import { useSpecStore } from '@/modules/spec/store';
import { formatSpecPath } from '@/shared/specPaths';
import {
  getListNavigationKey,
  getListNavigationTargetIndex,
} from '@/shared/ui/listKeyboard';
import { scrollPreviewWithShiftKey } from '@/shared/ui/previewScroll';
import { getTreeFoldAllShortcut } from '@/shared/ui/shortcuts';
import { MarkdownPreview } from '@/modules/editor/components/MarkdownPreview';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { useTasksStore } from '@/modules/tasks/store';
import { parseTaskFrontmatter } from '@/modules/tasks/taskMeta';
import { sortTasks } from '@/modules/tasks/taskView';
import {
  buildSpecTreeRows,
  collectSpecTreeAncestorKeys,
  collectSpecTreeKeys,
  fileRowKey,
  findSpecSearchRowKeys,
  type SpecTreeRow,
} from '@/modules/tasks/specTree';
import { SpecTaskTree } from '@/modules/tasks/components/SpecTaskTree';
import { SpecViewSwitcher } from '@/modules/tasks/components/SpecViewSwitcher';
import { openSessionById } from '@/modules/sessions/openSession';

interface SpecPickerProps {
  projectId: string;
  projectPath: string;
  fullWidth?: boolean;
  /**
   * Пути внутри `.spec/` (`<раздел>/<файл>.md` для файла или `<раздел>` для
   * каталога), чипы которых сейчас есть в черновике композера.
   */
  selectedPaths: string[];
  /** Пути `.task-manager/...` задач, чипы которых сейчас есть в черновике композера. */
  selectedTaskPaths?: string[];
  /** Вставить пути `.spec/` (или полные токены задач `/.task-manager/...`) в позицию последнего курсора композера. */
  onInsertPaths: (
    relativePaths: string[],
    options?: { focusComposer?: boolean },
  ) => void;
  /** Убрать чипы путей `.spec/`/задач из черновика композера. */
  onRemovePaths: (relativePaths: string[]) => void;
}

const EMPTY_PATHS: string[] = [];

interface SpeedSearchState {
  query: string;
  matchIndex: number;
}

function focusComposerAtEnd() {
  const focus = () => {
    const editor = document.querySelector<HTMLElement>(
      '[data-session-composer="true"]',
    );
    if (!editor) return;
    editor.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  };
  window.requestAnimationFrame(() => {
    focus();
    window.requestAnimationFrame(focus);
  });
}

export function SpecPicker({
  projectId,
  projectPath,
  fullWidth = false,
  selectedPaths,
  selectedTaskPaths = EMPTY_PATHS,
  onInsertPaths,
  onRemovePaths,
}: SpecPickerProps) {
  const sections = useSpecStore((state) => state.sections);
  const loading = useSpecStore((state) => state.loading);
  const error = useSpecStore((state) => state.error);
  const loadSpec = useSpecStore((state) => state.load);
  const tasks = useTasksStore((state) => state.tasks);
  const sort = useTasksStore((state) => state.sort);
  const loadTasks = useTasksStore((state) => state.load);
  const pickerView = useWorkspaceStore((state) => state.specPickerView);
  const setSpecPickerView = useWorkspaceStore((state) => state.setSpecPickerView);
  const cycleSpecPickerView = useWorkspaceStore((state) => state.cycleSpecPickerView);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [cursor, setCursor] = useState<string | null>(null);
  const [listFocused, setListFocused] = useState(false);
  const [speedSearch, setSpeedSearch] = useState<SpeedSearchState | null>(null);
  const [activeFile, setActiveFile] = useState<ProjectSpecFile | null>(null);
  const [activeTask, setActiveTask] = useState<ProjectTask | null>(null);
  const [previewContent, setPreviewContent] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const speedSearchInputRef = useRef<HTMLInputElement | null>(null);
  const previewScrollRef = useRef<HTMLDivElement | null>(null);
  const speedSearchOpen = speedSearch !== null;
  const specPickerWidth = useWorkspaceStore((state) => state.specPickerWidth);

  useEffect(() => {
    setActiveFile(null);
    setActiveTask(null);
    setExpanded({});
    setCursor(null);
    void loadSpec(projectId, { force: true });
    void loadTasks(projectId);
  }, [loadSpec, loadTasks, projectId]);

  useEffect(() => {
    if (loading) return;
    window.requestAnimationFrame(() => {
      listRef.current?.focus({ preventScroll: true });
    });
  }, [loading, projectId]);

  useEffect(() => {
    if (!speedSearchOpen) return;
    const input = speedSearchInputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    const length = input.value.length;
    input.setSelectionRange(length, length);
  }, [speedSearchOpen]);

  const sortedTasks = useMemo(() => sortTasks(tasks, sort), [tasks, sort]);
  /** В режиме «Всё» завершённые задачи скрываются, в «Задачи» — остаются отдельной группой. */
  const activeTasks = useMemo(
    () => sortedTasks.filter((task) => task.status !== 'done'),
    [sortedTasks],
  );
  const pickerTasks = pickerView === 'all' ? activeTasks : sortedTasks;

  /** Полное дерево/список без поиска и свёрнутых узлов — для проверки курсора и ключей строк. */
  const allTreeRows = useMemo<SpecTreeRow[]>(
    () =>
      buildSpecTreeRows({
        sections,
        tasks: pickerTasks,
        view: pickerView,
        sort,
        groupTasksByStatus: pickerView === 'tasks',
      }),
    [sections, pickerTasks, pickerView, sort],
  );

  useEffect(() => {
    if (loading) return;
    setCursor((previous) => {
      if (previous && allTreeRows.some((row) => row.key === previous)) return previous;
      if (pickerView === 'tasks') {
        return allTreeRows.find((row) => row.kind === 'task')?.key ?? null;
      }
      const firstTask = allTreeRows.find((row) => row.kind === 'task');
      if (firstTask) return firstTask.key;
      const firstFile = allTreeRows.find((row) => row.kind === 'file');
      if (firstFile) return firstFile.key;
      return allTreeRows[0]?.key ?? null;
    });
  }, [loading, allTreeRows, pickerView]);

  const searchActive = speedSearch !== null && speedSearch.query.trim().length > 0;

  const speedSearchMatchKeys = useMemo(
    () => findSpecSearchRowKeys(allTreeRows, speedSearch?.query ?? ''),
    [allTreeRows, speedSearch?.query],
  );

  const visibleRows = useMemo<SpecTreeRow[]>(
    () =>
      buildSpecTreeRows({
        sections,
        tasks: pickerTasks,
        view: pickerView,
        sort,
        groupTasksByStatus: pickerView === 'tasks',
        isCollapsed: (key) => expanded[key] === false,
      }),
    [sections, pickerTasks, expanded, pickerView, sort],
  );

  // Курсор на файле спецификации или задаче — справа показываем его Markdown-превью.
  useEffect(() => {
    if (!cursor) return;
    const row = visibleRows.find((item) => item.key === cursor);
    if (row?.kind === 'file') {
      setActiveFile(row.file);
      setActiveTask(null);
    } else if (row?.kind === 'task') {
      setActiveTask(row.task);
      setActiveFile(null);
    }
  }, [cursor, visibleRows]);

  const previewPath = activeFile ? activeFile.path : activeTask ? activeTask.path : null;
  const previewKind: 'spec' | 'task' | null = activeFile ? 'spec' : activeTask ? 'task' : null;

  useEffect(() => {
    if (!previewPath) {
      setPreviewContent('');
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);
    api<ProjectFileContent>(
      `/projects/${projectId}/file?path=${encodeURIComponent(previewPath)}`,
    )
      .then((data) => {
        if (cancelled) return;
        const raw = data.binary || !data.content ? '' : data.content;
        setPreviewContent(previewKind === 'task' ? parseTaskFrontmatter(raw).body : raw);
        setPreviewLoading(false);
      })
      .catch((loadError) => {
        if (cancelled) return;
        setPreviewContent('');
        setPreviewError(
          loadError instanceof Error
            ? loadError.message
            : 'Не удалось загрузить файл',
        );
        setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, previewPath, previewKind]);

  const treeRowByKey = useMemo(
    () => new Map(allTreeRows.map((row) => [row.key, row])),
    [allTreeRows],
  );
  const treeRowIndexByKey = useMemo(
    () => new Map(allTreeRows.map((row, index) => [row.key, index])),
    [allTreeRows],
  );
  const activeSpeedSearchIndex =
    speedSearch && speedSearchMatchKeys.length > 0
      ? Math.min(Math.max(0, speedSearch.matchIndex), speedSearchMatchKeys.length - 1)
      : -1;

  const revealTreeRow = (key: string) => {
    const ancestors = collectSpecTreeAncestorKeys(allTreeRows, key);
    if (ancestors.length === 0) return;
    setExpanded((previous) => {
      let changed = false;
      const next = { ...previous };
      for (const ancestor of ancestors) {
        if (next[ancestor] !== true) {
          next[ancestor] = true;
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  };

  const jumpToSearchMatch = (matchKeys: string[], matchIndex: number) => {
    const key = matchKeys[matchIndex];
    if (!key) return;
    revealTreeRow(key);
    setCursor(key);
  };

  const startSpeedSearch = (initialKey: string) => {
    const matchKeys = findSpecSearchRowKeys(allTreeRows, initialKey);
    let matchIndex = 0;
    const currentIndex = cursor ? treeRowIndexByKey.get(cursor) ?? -1 : -1;
    if (currentIndex >= 0) {
      const currentMatch = cursor ? matchKeys.indexOf(cursor) : -1;
      if (currentMatch >= 0) {
        matchIndex = currentMatch;
      } else {
        const after = matchKeys.findIndex(
          (key) => (treeRowIndexByKey.get(key) ?? -1) > currentIndex,
        );
        matchIndex = after >= 0 ? after : 0;
      }
    }
    setSpeedSearch({ query: initialKey, matchIndex });
    jumpToSearchMatch(matchKeys, matchIndex);
  };

  const updateSpeedSearchQuery = (value: string) => {
    const matchKeys = findSpecSearchRowKeys(allTreeRows, value);
    const currentMatch = cursor ? matchKeys.indexOf(cursor) : -1;
    const matchIndex = currentMatch >= 0 ? currentMatch : 0;
    setSpeedSearch({ query: value, matchIndex });
    jumpToSearchMatch(matchKeys, matchIndex);
  };

  const moveSpeedSearch = (delta: number) => {
    if (!speedSearch) return;
    const matchKeys = findSpecSearchRowKeys(allTreeRows, speedSearch.query);
    if (matchKeys.length === 0) return;
    const base = Math.min(Math.max(0, speedSearch.matchIndex), matchKeys.length - 1);
    const matchIndex = (base + delta + matchKeys.length) % matchKeys.length;
    setSpeedSearch({ ...speedSearch, matchIndex });
    jumpToSearchMatch(matchKeys, matchIndex);
  };

  const closeSpeedSearch = (refocusList = true) => {
    setSpeedSearch(null);
    if (refocusList) {
      window.requestAnimationFrame(() => listRef.current?.focus({ preventScroll: true }));
    }
  };

  const toggleNode = (key: string) => {
    setExpanded((previous) => ({
      ...previous,
      [key]: previous[key] === false,
    }));
  };

  const expandAllSections = () => {
    setExpanded({});
  };

  const collapseAllSections = () => {
    setExpanded(
      Object.fromEntries(collectSpecTreeKeys(sections).map((key) => [key, false])),
    );
  };

  /** Ссылка для вставки в композер для строки дерева (`.spec/` путь или токен задачи). */
  const refForRow = (row: SpecTreeRow): string | null => {
    if (row.kind === 'section') return row.section.name;
    if (row.kind === 'file') return row.file.relativePath;
    if (row.kind === 'task') return `/${row.task.path}`;
    return null;
  };

  /** Отмеченные пункты определяются чипами, реально присутствующими в черновике. */
  const isRowSelected = (row: SpecTreeRow): boolean => {
    if (row.kind === 'section') return selectedPaths.includes(row.section.name);
    if (row.kind === 'file') return selectedPaths.includes(row.file.relativePath);
    if (row.kind === 'task') return selectedTaskPaths.includes(row.task.path);
    return false;
  };

  /** Space / Ctrl+клик: вставить чип в позицию курсора или убрать его из черновика. */
  const toggleRowSelection = (row: SpecTreeRow) => {
    const ref = refForRow(row);
    if (!ref) return;
    if (isRowSelected(row)) onRemovePaths([ref]);
    else onInsertPaths([ref]);
  };

  const insertTokenAtCursor = (
    ref: string,
    rowKey: string | null,
    options?: { focusComposer?: boolean },
  ) => {
    onInsertPaths([ref], options);
    setSpeedSearch(null);
    if (rowKey) setCursor(rowKey);
    if (!options?.focusComposer) {
      window.requestAnimationFrame(() => listRef.current?.focus({ preventScroll: true }));
    }
  };

  /** Кнопка «Вставить» / Speed Search: вставить путь в позицию последнего курсора. */
  const insertRow = (row: SpecTreeRow, options?: { focusComposer?: boolean }) => {
    const ref = refForRow(row);
    if (!ref) return;
    insertTokenAtCursor(ref, row.key, options);
  };

  /** Подставляет путь `/.spec/...` в композер в позицию курсора (превью остаётся открытым). */
  const chooseFile = (file: ProjectSpecFile) => {
    insertTokenAtCursor(file.relativePath, fileRowKey(file.relativePath));
  };

  const chooseTask = (task: ProjectTask) => {
    const rowKey =
      allTreeRows.find((row) => row.kind === 'task' && row.task.id === task.id)?.key ?? null;
    insertTokenAtCursor(`/${task.path}`, rowKey);
  };

  const moveCursorTo = (target: SpecTreeRow | undefined) => {
    if (!target) return;
    setCursor(target.key);
  };

  const handleRowClick = (
    row: SpecTreeRow,
    event: ReactMouseEvent<HTMLDivElement>,
  ) => {
    listRef.current?.focus({ preventScroll: true });
    setCursor(row.key);
    const modifier = event.ctrlKey || event.metaKey;
    if (row.kind === 'unbound' || row.kind === 'task-group') {
      toggleNode(row.key);
      return;
    }
    if (modifier) {
      toggleRowSelection(row);
      return;
    }
    if (row.kind === 'section') {
      toggleNode(row.key);
      return;
    }
    if (row.kind === 'file') {
      if (row.hasChildren) toggleNode(row.key);
    }
  };
  const handleListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (scrollPreviewWithShiftKey(event, previewScrollRef.current)) return;
    const key = event.key;
    const currentIndex = cursor
      ? visibleRows.findIndex((row) => row.key === cursor)
      : -1;
    const currentRow = currentIndex >= 0 ? visibleRows[currentIndex] : null;

    const navigationKey = getListNavigationKey(key);
    if (navigationKey) {
      event.preventDefault();
      if (visibleRows.length === 0) return;
      const nextIndex = getListNavigationTargetIndex({
        key: navigationKey,
        currentIndex,
        itemCount: visibleRows.length,
        container: listRef.current,
        referenceRow: cursor ? rowRefs.current.get(cursor) : null,
      });
      if (nextIndex >= 0) moveCursorTo(visibleRows[nextIndex]);
      return;
    }

    if (key === 'ArrowRight') {
      if (!currentRow) return;
      event.preventDefault();
      if (
        currentRow.kind === 'section' ||
        currentRow.kind === 'file' ||
        currentRow.kind === 'unbound' ||
        currentRow.kind === 'task-group'
      ) {
        const expandable = currentRow.kind !== 'file' || currentRow.hasChildren;
        if (!currentRow.expanded) {
          if (expandable) toggleNode(currentRow.key);
          return;
        }
        const nextRow = visibleRows[currentIndex + 1];
        if (nextRow && nextRow.parentKey === currentRow.key) moveCursorTo(nextRow);
      }
      return;
    }

    if (key === 'ArrowLeft') {
      if (!currentRow) return;
      event.preventDefault();
      if (
        currentRow.kind === 'section' ||
        currentRow.kind === 'file' ||
        currentRow.kind === 'unbound' ||
        currentRow.kind === 'task-group'
      ) {
        const expandable = currentRow.kind !== 'file' || currentRow.hasChildren;
        if (currentRow.expanded && expandable) {
          toggleNode(currentRow.key);
          return;
        }
      }
      if (currentRow.parentKey) {
        const parentRow = visibleRows.find((row) => row.key === currentRow.parentKey);
        if (parentRow) moveCursorTo(parentRow);
      }
      return;
    }

    if (key === ' ') {
      if (!currentRow) return;
      event.preventDefault();
      event.stopPropagation();
      if (currentRow.kind === 'unbound' || currentRow.kind === 'task-group') {
        toggleNode(currentRow.key);
        return;
      }
      // WebStorm-логика множественного выбора: Space отмечает/снимает фокусный
      // пункт (файл, каталог или задачу), сохраняя уже отмеченные другие.
      toggleRowSelection(currentRow);
      return;
    }

    if (key === 'Enter') {
      if (!currentRow) return;
      event.preventDefault();
      event.stopPropagation();
      if (currentRow.kind === 'unbound' || currentRow.kind === 'task-group') {
        toggleNode(currentRow.key);
        return;
      }
      // Enter на файле/разделе/задаче подставляет путь в композер (одиночный
      // выбор) и переводит фокус в композер; раскрытие/сворачивание — стрелками ←/→ или кликом.
      insertRow(currentRow, { focusComposer: true });
      return;
    }

    if (
      key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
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
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      const index = activeSpeedSearchIndex >= 0 ? activeSpeedSearchIndex : 0;
      const key = speedSearchMatchKeys[index];
      const row = key ? treeRowByKey.get(key) : undefined;
      if (row && (row.kind === 'file' || row.kind === 'task')) {
        insertRow(row, event.key === 'Enter' ? { focusComposer: true } : undefined);
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSpeedSearch();
    }
  };

  const handleRootKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (scrollPreviewWithShiftKey(event, previewScrollRef.current)) return;
    const isMod = event.ctrlKey || event.metaKey;

    // Alt+←/→ — переключить, что показывать в обзорщике: Всё / Спека / Задачи.
    if (
      event.altKey &&
      !isMod &&
      !event.shiftKey &&
      !event.nativeEvent.getModifierState('AltGraph') &&
      (event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight' ||
        event.code === 'ArrowLeft' ||
        event.code === 'ArrowRight')
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      const direction =
        event.key === 'ArrowRight' || event.code === 'ArrowRight' ? 'next' : 'prev';
      cycleSpecPickerView(direction);
      return;
    }

    // WebStorm-логика дерева: Ctrl/Cmd+Numpad ± или Ctrl/Cmd+=/- — раскрыть/свернуть все разделы.
    const treeFold = getTreeFoldAllShortcut(event.nativeEvent);
    if (treeFold) {
      event.preventDefault();
      event.stopPropagation();
      if (treeFold === 'expand-all') expandAllSections();
      else collapseAllSections();
      return;
    }

    if (event.key === 'Tab' && !isMod && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) {
        listRef.current?.focus({ preventScroll: true });
      } else {
        focusComposerAtEnd();
      }
    }
  };

  return (
    <div
      data-spec-picker-root="true"
      data-spec-picker-view={pickerView}
      className="flex min-h-0 flex-1 flex-col overflow-hidden p-2"
      onKeyDown={handleRootKeyDown}
    >
      <div
        className={`mx-auto flex min-h-0 w-full flex-1 overflow-hidden rounded-lg border border-slate-700/60 bg-[#2b2d30] ${
          fullWidth ? 'max-w-none' : 'max-w-6xl'
        }`}
      >
        <div
          style={{ width: specPickerWidth }}
          className="flex min-h-0 shrink-0 flex-col border-r border-black/30 bg-[#2b2d30]"
        >
          <div className="flex shrink-0 items-center gap-1.5 border-b border-black/30 px-2 py-1.5">
            <Sparkles size={12} className="shrink-0 text-blue-400" />
            <span className="min-w-0 flex-1 truncate text-[11px] font-semibold uppercase tracking-wide text-slate-200">
              Спецификация и задачи
            </span>
            <span
              title="Ctrl+Num+ / Ctrl+= — раскрыть все разделы, Ctrl+Num− / Ctrl+- — свернуть; Ctrl+Shift+Alt+←/→ — ширина оглавления"
              className="shrink-0 rounded bg-white/5 px-1 font-mono text-[9px] leading-4 text-slate-500"
            >
              Ctrl+±
            </span>
          </div>
          <div
            title={projectPath}
            className="shrink-0 truncate border-b border-black/20 px-2 py-0.5 font-mono text-[9px] text-slate-500"
          >
            {projectPath}
          </div>

          <SpecViewSwitcher
            value={pickerView}
            onChange={setSpecPickerView}
            modeAttribute="data-spec-picker-view-mode"
            className="border-b border-black/20 px-1 py-0.5"
          />

          <SpecTaskTree
            rows={visibleRows}
            variant="compact"
            listRef={listRef}
            rowRefs={rowRefs}
            cursorKey={cursor}
            listFocused={listFocused}
            searchOpen={speedSearchOpen}
            searchQuery={searchActive ? speedSearch?.query ?? '' : ''}
            isRowSelected={isRowSelected}
            onRowClick={handleRowClick}
            onTaskOpenSession={(task) => {
              const sessionId =
                (task.status === 'in-progress' ? task.executingSession?.id : null) ??
                task.worktreeDone?.sessionId;
              if (sessionId) openSessionById(sessionId);
            }}
            onFocus={() => setListFocused(true)}
            onBlur={() => setListFocused(false)}
            onKeyDown={handleListKeyDown}
            listDataProps={{ 'data-spec-picker': 'true' }}
            ariaLabel="Спецификация проекта"
            loading={loading}
            error={error}
            emptyMessage={
              pickerView === 'tasks'
                ? 'Задач пока нет'
                : sections.length === 0
                  ? 'В проекте нет папки spec со спецификацией.'
                  : 'Спецификация пуста'
            }
          />

          {speedSearchOpen && (
            <div
              data-spec-speed-search="true"
              className="flex shrink-0 items-center gap-1 border-t border-blue-500/60 bg-[#2b2d30] px-1.5 py-1"
            >
              <Search size={11} className="shrink-0 text-blue-400" />
              <input
                ref={speedSearchInputRef}
                value={speedSearch.query}
                onChange={(event) => updateSpeedSearchQuery(event.target.value)}
                onKeyDown={handleSpeedSearchKeyDown}
                onBlur={(event) => {
                  const next = event.relatedTarget as HTMLElement | null;
                  if (!next || !next.closest('[data-spec-speed-search="true"]')) {
                    setSpeedSearch(null);
                  }
                }}
                placeholder="Поиск по спецификации…"
                className="min-w-0 flex-1 bg-transparent text-[11px] text-slate-100 outline-none placeholder:text-slate-500"
              />
              <span className="shrink-0 text-[9px] tabular-nums text-slate-500">
                {speedSearch.query.trim()
                  ? speedSearchMatchKeys.length > 0
                    ? `${activeSpeedSearchIndex + 1}/${speedSearchMatchKeys.length}`
                    : 'нет'
                  : ''}
              </span>
              <button
                type="button"
                title="Очистить и закрыть (Esc)"
                aria-label="Закрыть поиск"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => closeSpeedSearch()}
                className="rounded p-0.5 text-slate-500 transition hover:bg-white/10 hover:text-white"
              >
                <X size={11} />
              </button>
            </div>
          )}

          <div
            title="↑↓/Ctrl+↑↓ — фокус, Space — вставить/убрать чип и остаться в дереве, Enter — вставить чип и перейти в композер, ←/→ — свернуть/развернуть, Alt+←/→ — Всё/Спека/Задачи, Tab — в чат, Shift+Tab — назад, Shift+стрелки — прокрутка превью, Ctrl+Shift+Alt+←/→ — ширина"
            className="shrink-0 truncate border-t border-black/20 px-2 py-0.5 text-[9px] text-slate-500"
          >
            ↑↓/Ctrl+↑↓ — фокус · Space — вставить/убрать · Enter — вставить в чат · ←/→ — свернуть
          </div>
        </div>

        <div
          data-spec-preview="true"
          className="flex min-h-0 min-w-0 flex-1 flex-col bg-[#1d1d26]"
        >
          {activeFile || activeTask ? (
            <>
              <div className="flex shrink-0 items-center gap-1.5 border-b border-black/30 bg-[#2b2d30] px-2.5 py-1">
                {activeFile ? (
                  <FileText size={12} className="shrink-0 text-blue-400" />
                ) : (
                  <ListTodo size={12} className="shrink-0 text-amber-400" />
                )}
                <span className="min-w-0 truncate text-[11px] font-medium text-slate-200">
                  {activeFile
                    ? activeFile.title
                    : activeTask?.title || activeTask?.id}
                </span>
                <span
                  title={activeFile ? activeFile.relativePath : activeTask?.path}
                  className="min-w-0 flex-1 truncate font-mono text-[9px] text-slate-500"
                >
                  {activeFile
                    ? formatSpecPath(activeFile.relativePath)
                    : activeTask?.path}
                </span>
                {activeTask?.status === 'in-progress' && (
                  <span
                    data-spec-task-in-progress="true"
                    data-task-executing-session={
                      activeTask.executingSession?.id ?? undefined
                    }
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-sky-500/50 bg-sky-950/40 px-1 py-0.5 text-[9px] font-medium text-sky-200"
                  >
                    <Loader2 size={9} className="animate-spin" />
                    in-progress
                    {activeTask.executingSession && (
                      <button
                        type="button"
                        data-task-open-session={activeTask.executingSession.id}
                        title={`Открыть AI-сессию «${
                          activeTask.executingSession.title ||
                          activeTask.executingSession.id
                        }»`}
                        onClick={() => openSessionById(activeTask.executingSession!.id)}
                        className="rounded border border-sky-400/50 px-1 text-[9px] text-sky-100 transition hover:bg-sky-500/35 hover:text-white"
                      >
                        Сессия
                      </button>
                    )}
                  </span>
                )}
                {activeTask &&
                  activeTask.status !== 'done' &&
                  activeTask.status !== 'in-progress' &&
                  activeTask.worktreeDone && (
                    <span
                      data-spec-task-worktree-done="true"
                      data-task-worktree-done="true"
                      data-task-worktree-done-session={activeTask.worktreeDone.sessionId}
                      title={`Готово в отдельной ветке ${activeTask.worktreeDone.branch}: выполнила AI-сессия «${
                        activeTask.worktreeDone.sessionTitle ||
                        activeTask.worktreeDone.sessionId
                      }» (${activeTask.worktreeDone.sessionId}). Ветка ещё не вмержена.`}
                      className="inline-flex shrink-0 items-center gap-1 rounded border border-emerald-500/50 bg-violet-950/40 px-1 py-0.5 text-[9px] font-medium text-emerald-200"
                    >
                      <GitBranch size={9} className="text-violet-300" />
                      <Check size={9} className="text-emerald-300" />
                      готово в ветке
                      <button
                        type="button"
                        data-task-open-session={activeTask.worktreeDone.sessionId}
                        title={`Открыть AI-сессию «${
                          activeTask.worktreeDone.sessionTitle ||
                          activeTask.worktreeDone.sessionId
                        }»`}
                        onClick={() =>
                          openSessionById(activeTask.worktreeDone!.sessionId)
                        }
                        className="rounded border border-emerald-400/50 px-1 text-[9px] text-emerald-100 transition hover:bg-emerald-500/35 hover:text-white"
                      >
                        Сессия
                      </button>
                    </span>
                  )}
                <button
                  type="button"
                  title={
                    activeFile
                      ? 'Подставить путь файла в композер (Enter)'
                      : 'Подставить задачу в композер (Enter)'
                  }
                  onClick={() =>
                    activeFile ? chooseFile(activeFile) : activeTask && chooseTask(activeTask)
                  }
                  className="flex shrink-0 items-center gap-1 rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:border-blue-500/60 hover:bg-blue-600/20 hover:text-white"
                >
                  <CornerDownLeft size={10} />
                  Вставить
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-hidden">
                {previewLoading ? (
                  <div className="flex h-full items-center justify-center gap-1.5 text-[11px] text-slate-500">
                    <Loader2 size={12} className="animate-spin" />
                    Загрузка…
                  </div>
                ) : previewError ? (
                  <div className="px-4 py-4 text-[11px] text-red-300">{previewError}</div>
                ) : (
                  <MarkdownPreview
                    key={
                      activeFile
                        ? activeFile.path
                        : `task:${activeTask?.id ?? ''}`
                    }
                    content={previewContent}
                    scrollContainerRef={previewScrollRef}
                  />
                )}
              </div>
            </>
          ) : (
            <div className="flex h-full items-center justify-center px-4 text-center text-[11px] text-slate-500">
              Выберите файл спецификации или задачу слева, чтобы посмотреть содержимое.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
