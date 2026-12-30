import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  CornerDownLeft,
  FileText,
  Layers,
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
  ProjectSpecSection,
  ProjectTask,
} from '@/shared/types';
import { useSpecStore } from '@/modules/spec/store';
import { formatSpecDisplayName, formatSpecPath } from '@/shared/specPaths';
import { getListPageStep, getPageTargetIndex } from '@/shared/ui/listKeyboard';
import { getTreeFoldAllShortcut } from '@/shared/ui/shortcuts';
import { MarkdownPreview } from '@/modules/editor/components/MarkdownPreview';
import { useWorkspaceStore, type SpecPickerView } from '@/modules/workspace/store';
import { useTasksStore } from '@/modules/tasks/store';
import { parseTaskFrontmatter } from '@/modules/tasks/taskMeta';
import { sortTasks } from '@/modules/tasks/taskView';
import {
  buildSpecTreeRows,
  fileRowKey,
  sectionRowKey,
  UNBOUND_KEY,
  type SpecTreeRow,
} from '@/modules/tasks/specTree';
import { SpecTaskTree } from '@/modules/tasks/components/SpecTaskTree';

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
  onInsertPaths: (relativePaths: string[]) => void;
  /** Убрать чипы путей `.spec/`/задач из черновика композера. */
  onRemovePaths: (relativePaths: string[]) => void;
}

const EMPTY_PATHS: string[] = [];

interface SpeedSearchState {
  query: string;
  matchIndex: number;
}

type SpeedSearchMatch =
  | { kind: 'file'; file: ProjectSpecFile }
  | { kind: 'task'; task: ProjectTask };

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

  const allFileRows = useMemo(
    () =>
      sections.flatMap((section) =>
        section.files.map((file) => ({ section, file })),
      ),
    [sections],
  );

  const sortedTasks = useMemo(() => sortTasks(tasks, 'priority'), [tasks]);

  /** Полное дерево/список без поиска и свёрнутых узлов — для проверки курсора и ключей строк. */
  const allTreeRows = useMemo<SpecTreeRow[]>(
    () =>
      buildSpecTreeRows({
        sections,
        tasks: sortedTasks,
        view: pickerView,
      }),
    [sections, sortedTasks, pickerView],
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

  const fileHaystack = (section: ProjectSpecSection, file: ProjectSpecFile) =>
    `${section.name} ${formatSpecDisplayName(section.name)} ${file.name} ${formatSpecDisplayName(file.name)} ${file.path} ${file.relativePath} ${file.title} ${file.description}`.toLowerCase();

  const taskHaystack = (task: ProjectTask) =>
    `${task.title} ${task.id} ${task.path} ${task.spec.join(' ')}`.toLowerCase();

  const findSpeedSearchMatches = (query: string): SpeedSearchMatch[] => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const matches: SpeedSearchMatch[] = [];
    if (pickerView !== 'tasks') {
      for (const { section, file } of allFileRows) {
        if (fileHaystack(section, file).includes(needle)) {
          matches.push({ kind: 'file', file });
        }
      }
    }
    if (pickerView !== 'spec') {
      for (const task of sortedTasks) {
        if (taskHaystack(task).includes(needle)) {
          matches.push({ kind: 'task', task });
        }
      }
    }
    return matches;
  };

  const speedSearchMatches = useMemo(() => {
    const query = speedSearch?.query ?? '';
    return findSpeedSearchMatches(query);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allFileRows, sortedTasks, pickerView, speedSearch?.query]);

  const searchActive = speedSearch !== null && speedSearch.query.trim().length > 0;

  const visibleRows = useMemo<SpecTreeRow[]>(() => {
    if (!searchActive) {
      return buildSpecTreeRows({
        sections,
        tasks: sortedTasks,
        view: pickerView,
        isCollapsed: (key) => expanded[key] === false,
      });
    }
    const matchedFiles = new Set<string>();
    const matchedTaskIds = new Set<string>();
    for (const match of speedSearchMatches) {
      if (match.kind === 'file') matchedFiles.add(match.file.relativePath);
      else matchedTaskIds.add(match.task.id);
    }
    const matchedTasks = sortedTasks.filter((task) => matchedTaskIds.has(task.id));
    if (pickerView === 'tasks') {
      return buildSpecTreeRows({ sections, tasks: matchedTasks, view: 'tasks' });
    }
    if (pickerView === 'spec') {
      return buildSpecTreeRows({
        sections,
        view: 'spec',
        isCollapsed: (key) => expanded[key] === false,
        searchActive: true,
        fileFilter: (_section, file) => matchedFiles.has(file.relativePath),
      });
    }
    return buildSpecTreeRows({
      sections,
      tasks: matchedTasks,
      view: 'all',
      isCollapsed: (key) => expanded[key] === false,
      searchActive: true,
      fileFilter: (_section, file) => matchedFiles.has(file.relativePath),
    });
  }, [
    sections,
    sortedTasks,
    expanded,
    searchActive,
    speedSearchMatches,
    pickerView,
  ]);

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

  const cursorKeyForMatch = (match: SpeedSearchMatch): string => {
    if (match.kind === 'file') return fileRowKey(match.file.relativePath);
    return (
      allTreeRows.find((row) => row.kind === 'task' && row.task.id === match.task.id)?.key ??
      `task:unbound:${match.task.id}`
    );
  };

  const orderedSearchKeys = useMemo(
    () => [
      ...sortedTasks.map((task) =>
        cursorKeyForMatch({ kind: 'task', task }),
      ),
      ...allFileRows.map(({ file }) => fileRowKey(file.relativePath)),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sortedTasks, allFileRows, allTreeRows],
  );
  const activeSpeedSearchIndex =
    speedSearch && speedSearchMatches.length > 0
      ? Math.min(Math.max(0, speedSearch.matchIndex), speedSearchMatches.length - 1)
      : -1;

  const startSpeedSearch = (initialKey: string) => {
    const matches = findSpeedSearchMatches(initialKey);
    const matchKeys = matches.map(cursorKeyForMatch);
    let matchIndex = 0;
    const currentIndex = cursor ? orderedSearchKeys.indexOf(cursor) : -1;
    if (currentIndex >= 0) {
      const currentMatch = cursor ? matchKeys.indexOf(cursor) : -1;
      if (currentMatch >= 0) {
        matchIndex = currentMatch;
      } else {
        const after = matchKeys.findIndex(
          (key) => orderedSearchKeys.indexOf(key) > currentIndex,
        );
        matchIndex = after >= 0 ? after : 0;
      }
    }
    setSpeedSearch({ query: initialKey, matchIndex });
    if (matchKeys[matchIndex]) setCursor(matchKeys[matchIndex]);
  };

  const updateSpeedSearchQuery = (value: string) => {
    const matches = findSpeedSearchMatches(value);
    const matchKeys = matches.map(cursorKeyForMatch);
    const currentMatch = cursor ? matchKeys.indexOf(cursor) : -1;
    const matchIndex = currentMatch >= 0 ? currentMatch : 0;
    setSpeedSearch({ query: value, matchIndex });
    if (matchKeys[matchIndex]) setCursor(matchKeys[matchIndex]);
  };

  const moveSpeedSearch = (delta: number) => {
    if (!speedSearch) return;
    const matches = findSpeedSearchMatches(speedSearch.query);
    if (matches.length === 0) return;
    const matchKeys = matches.map(cursorKeyForMatch);
    const base = Math.min(Math.max(0, speedSearch.matchIndex), matches.length - 1);
    const matchIndex = (base + delta + matches.length) % matches.length;
    setSpeedSearch({ ...speedSearch, matchIndex });
    setCursor(matchKeys[matchIndex]);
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
    const keys: string[] = [];
    for (const section of sections) {
      keys.push(sectionRowKey(section.name));
      for (const file of section.files) keys.push(fileRowKey(file.relativePath));
    }
    keys.push(UNBOUND_KEY);
    setExpanded(Object.fromEntries(keys.map((key) => [key, false])));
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

  const insertTokenAtCursor = (ref: string, rowKey: string | null) => {
    onInsertPaths([ref]);
    setSpeedSearch(null);
    if (rowKey) setCursor(rowKey);
    window.requestAnimationFrame(() => listRef.current?.focus({ preventScroll: true }));
  };

  /** Enter / кнопка «Вставить» / Speed Search: вставить путь в позицию последнего курсора. */
  const insertRow = (row: SpecTreeRow) => {
    const ref = refForRow(row);
    if (!ref) return;
    insertTokenAtCursor(ref, row.key);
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
    if (row.kind === 'unbound') {
      if (!searchActive) toggleNode(row.key);
      return;
    }
    if (modifier) {
      toggleRowSelection(row);
      return;
    }
    if (row.kind === 'section') {
      if (!searchActive) toggleNode(row.key);
      return;
    }
    if (row.kind === 'file') {
      if (row.hasChildren && !searchActive) toggleNode(row.key);
    }
  };
  /**
   * Shift+стрелки / Shift+PageUp/PageDown в обзорщике прокручивают Markdown-превью
   * («саму спеку»), а не перемещают курсор по дереву.
   */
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
    const scroller = previewScrollRef.current;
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
    const currentIndex = cursor
      ? visibleRows.findIndex((row) => row.key === cursor)
      : -1;
    const currentRow = currentIndex >= 0 ? visibleRows[currentIndex] : null;

    if (
      key === 'ArrowDown' ||
      key === 'ArrowUp' ||
      key === 'PageDown' ||
      key === 'PageUp' ||
      key === 'Home' ||
      key === 'End'
    ) {
      event.preventDefault();
      if (visibleRows.length === 0) return;
      let nextIndex = 0;
      if (key === 'Home') nextIndex = 0;
      else if (key === 'End') nextIndex = visibleRows.length - 1;
      else if (key === 'PageDown' || key === 'PageUp') {
        const referenceRow = cursor ? rowRefs.current.get(cursor) : null;
        const pageStep = getListPageStep(listRef.current, referenceRow ?? null);
        nextIndex = getPageTargetIndex(
          key === 'PageDown' ? 'down' : 'up',
          currentIndex,
          visibleRows.length,
          pageStep,
        );
      } else if (currentIndex < 0) {
        nextIndex = key === 'ArrowDown' ? 0 : visibleRows.length - 1;
      } else {
        const delta = key === 'ArrowDown' ? 1 : -1;
        nextIndex = Math.min(
          visibleRows.length - 1,
          Math.max(0, currentIndex + delta),
        );
      }
      moveCursorTo(visibleRows[nextIndex]);
      return;
    }

    if (key === 'ArrowRight') {
      if (!currentRow) return;
      event.preventDefault();
      if (
        currentRow.kind === 'section' ||
        currentRow.kind === 'file' ||
        currentRow.kind === 'unbound'
      ) {
        const expandable = currentRow.kind !== 'file' || currentRow.hasChildren;
        if (!currentRow.expanded) {
          if (expandable && !searchActive) toggleNode(currentRow.key);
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
        currentRow.kind === 'unbound'
      ) {
        const expandable = currentRow.kind !== 'file' || currentRow.hasChildren;
        if (currentRow.expanded && expandable && !searchActive) {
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
      if (currentRow.kind === 'unbound') {
        if (!searchActive) toggleNode(currentRow.key);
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
      if (currentRow.kind === 'unbound') {
        if (!searchActive) toggleNode(currentRow.key);
        return;
      }
      // Enter на файле/разделе/задаче подставляет путь в композер (одиночный
      // выбор); раскрытие/сворачивание — стрелками ←/→ или кликом.
      insertRow(currentRow);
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
      const match = speedSearchMatches[index];
      if (match) {
        if (match.kind === 'file') chooseFile(match.file);
        else chooseTask(match.task);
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
    if (scrollPreviewWithShiftKey(event)) return;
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

          <div
            role="group"
            aria-label="Что показать: спецификация и задачи"
            title="Alt+←/→ — переключить «Всё / Спека / Задачи»"
            className="flex shrink-0 items-center gap-0.5 border-b border-black/20 px-1 py-0.5"
          >
            {([
              { value: 'all' as SpecPickerView, label: 'Всё', icon: Layers },
              { value: 'spec' as SpecPickerView, label: 'Спека', icon: FileText },
              { value: 'tasks' as SpecPickerView, label: 'Задачи', icon: ListTodo },
            ]).map((item) => {
              const Icon = item.icon;
              const active = pickerView === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  data-spec-picker-view-mode={item.value}
                  aria-pressed={active}
                  title={`${item.label} (Alt+←/→)`}
                  onClick={() => setSpecPickerView(item.value)}
                  className={`flex min-w-0 flex-1 items-center justify-center gap-1 rounded px-1 py-0.5 text-[10px] transition ${
                    active
                      ? 'bg-blue-600/25 text-blue-200'
                      : 'text-slate-400 hover:bg-white/5 hover:text-slate-200'
                  }`}
                >
                  <Icon size={10} className="shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>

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
            onFocus={() => setListFocused(true)}
            onBlur={() => setListFocused(false)}
            onKeyDown={handleListKeyDown}
            listDataProps={{ 'data-spec-picker': 'true' }}
            ariaLabel="Спецификация проекта"
            loading={loading}
            error={error}
            emptyMessage={
              searchActive
                ? 'Ничего не найдено'
                : pickerView === 'tasks'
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
                  ? speedSearchMatches.length > 0
                    ? `${activeSpeedSearchIndex + 1}/${speedSearchMatches.length}`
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
            title="↑↓/Ctrl+↑↓ — фокус, Space — вставить/убрать чип в позиции курсора, Enter — вставить в позицию курсора, ←/→ — свернуть/развернуть, Alt+←/→ — Всё/Спека/Задачи, Tab — в чат, Shift+Tab — назад, Shift+стрелки — прокрутка превью, Ctrl+Shift+Alt+←/→ — ширина"
            className="shrink-0 truncate border-t border-black/20 px-2 py-0.5 text-[9px] text-slate-500"
          >
            ↑↓/Ctrl+↑↓ — фокус · Space — вставить/убрать · Enter — вставить · ←/→ — свернуть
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
