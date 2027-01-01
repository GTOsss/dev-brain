import {
  useEffect,
  useMemo,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  Inbox,
  ListTodo,
  Loader2,
} from 'lucide-react';
import {
  TASK_STATUS_LABELS,
  TASK_STATUS_SHORT_LABELS,
  type ProjectTask,
} from '@/shared/types';
import { formatSpecDisplayName, formatSpecPath } from '@/shared/specPaths';
import { useFileTreeStore } from '@/modules/projects/fileTreeStore';
import { buildGitTreeLookup, resolvePathGitStatus } from '@/modules/projects/gitTree';
import { GIT_STATUS_LABELS, getGitStatusVisual } from '@/modules/git/status';
import {
  formatTaskDateExact,
  priorityToneClass,
  taskStatusToneClass,
} from '../taskView';
import { TaskDateMeta } from './TaskDateMeta';
import type { SpecTreeRow } from '../specTree';

export type SpecTaskTreeVariant = 'compact' | 'full';

export interface SpecTaskTreeProps {
  rows: SpecTreeRow[];
  variant: SpecTaskTreeVariant;
  listRef: RefObject<HTMLDivElement>;
  rowRefs: MutableRefObject<Map<string, HTMLDivElement>>;
  cursorKey: string | null;
  listFocused: boolean;
  searchOpen: boolean;
  searchQuery: string;
  isRowSelected: (row: SpecTreeRow) => boolean;
  /** Путь, выбранный в дереве проекта (`useFileTreeStore.selectedPath`). */
  explorerSelectedPath?: string | null;
  /** Путь файла, открытого в редакторе (`useFileTreeStore.openedFilePath`). */
  openedFilePath?: string | null;
  onRowClick: (row: SpecTreeRow, event: ReactMouseEvent<HTMLDivElement>) => void;
  onRowContextMenu?: (row: SpecTreeRow, event: ReactMouseEvent<HTMLDivElement>) => void;
  onTaskToggleStatus?: (task: ProjectTask) => void;
  /** Открыть AI-сессию, которая выполняет задачу (статус «В работе»). */
  onTaskOpenSession?: (task: ProjectTask) => void;
  onFocus: () => void;
  onBlur: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  listDataProps: Record<string, string | boolean>;
  ariaLabel: string;
  loading?: boolean;
  loadingMessage?: string;
  error?: string | null;
  emptyMessage?: string | null;
}

export function HighlightedText({ text, query }: { text: string; query: string }) {
  const needle = query.trim();
  if (!needle) return <>{text}</>;
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  let from = 0;
  let index = lowerText.indexOf(lowerNeedle, from);
  if (index === -1) return <>{text}</>;
  const parts: ReactNode[] = [];
  let partKey = 0;
  while (index !== -1) {
    if (index > from) parts.push(text.slice(from, index));
    parts.push(
      <span key={partKey++} className="rounded-sm bg-blue-500/50">
        {text.slice(index, index + needle.length)}
      </span>,
    );
    from = index + needle.length;
    index = lowerText.indexOf(lowerNeedle, from);
  }
  if (from < text.length) parts.push(text.slice(from));
  return <>{parts}</>;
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
      title={done ? 'Вернуть в работу (Space)' : 'Отметить выполненной (Space)'}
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

/**
 * Общее дерево/список спецификации и задач для `TasksPanel` (режим `full`) и
 * `SpecPicker` (режим `compact`): разметка строк, индикаторы курсора/выбора,
 * бейджи и пустые состояния. Навигация и действия остаются у потребителей.
 */
export function SpecTaskTree({
  rows,
  variant,
  listRef,
  rowRefs,
  cursorKey,
  listFocused,
  searchOpen,
  searchQuery,
  isRowSelected,
  explorerSelectedPath = null,
  openedFilePath = null,
  onRowClick,
  onRowContextMenu,
  onTaskToggleStatus,
  onTaskOpenSession,
  onFocus,
  onBlur,
  onKeyDown,
  listDataProps,
  ariaLabel,
  loading = false,
  loadingMessage = 'Загрузка…',
  error = null,
  emptyMessage = null,
}: SpecTaskTreeProps) {
  const compact = variant === 'compact';
  const listActive = listFocused || searchOpen;
  const gitEntries = useFileTreeStore((state) => state.gitEntries);
  const gitLookup = useMemo(() => buildGitTreeLookup(gitEntries), [gitEntries]);
  // Количество вхождений задачи в дереве и ключ её основной (фокусной) строки:
  // фокус — строка под курсором, если курсор стоит на одном из вхождений задачи,
  // иначе первое вхождение. Остальные вхождения — дубликаты.
  const taskOccurrences = useMemo(() => {
    const counts = new Map<string, number>();
    const keysByTask = new Map<string, string[]>();
    for (const row of rows) {
      if (row.kind !== 'task') continue;
      counts.set(row.task.id, (counts.get(row.task.id) ?? 0) + 1);
      const keys = keysByTask.get(row.task.id) ?? [];
      keys.push(row.key);
      keysByTask.set(row.task.id, keys);
    }
    const primaryKeys = new Map<string, string>();
    for (const [taskId, keys] of keysByTask) {
      primaryKeys.set(
        taskId,
        cursorKey && keys.includes(cursorKey) ? cursorKey : keys[0],
      );
    }
    return { counts, primaryKeys };
  }, [rows, cursorKey]);

  // Показываем строку курсора в видимой области только при смене курсора (или
  // когда строка нового курсора появилась в DOM после смены ключа), а не на
  // каждое пересоздание массива `rows` фоновым обновлением задач: иначе
  // позиция скролла, которую пользователь увёл колесом/скролбаром от строки
  // курсора, сбрасывалась бы к нему при каждом polling.
  const revealedCursorKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!cursorKey) {
      revealedCursorKeyRef.current = null;
      return;
    }
    const node = rowRefs.current.get(cursorKey);
    if (!node) {
      // Строка курсора ещё не отрисована — прокрутим, когда `rows` пересоберутся.
      revealedCursorKeyRef.current = null;
      return;
    }
    if (revealedCursorKeyRef.current === cursorKey) return;
    revealedCursorKeyRef.current = cursorKey;
    node.scrollIntoView({ block: 'nearest' });
  }, [cursorKey, rows, rowRefs]);

  const registerRow = (key: string, node: HTMLDivElement | null) => {
    if (node) rowRefs.current.set(key, node);
    else rowRefs.current.delete(key);
  };

  return (
    <div
      ref={listRef}
      {...listDataProps}
      role="tree"
      aria-label={ariaLabel}
      aria-multiselectable={compact ? true : undefined}
      tabIndex={0}
      onFocus={onFocus}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
      className={`min-h-0 flex-1 overflow-y-auto outline-none ${
        compact ? 'p-1' : 'p-1.5'
      } ${listFocused ? 'ring-1 ring-inset ring-blue-500/40' : ''}`}
    >
      {loading ? (
        <div
          className={`flex items-center px-2 py-3 text-slate-400 ${
            compact ? 'gap-1.5 text-[11px]' : 'gap-2 text-xs'
          }`}
        >
          <Loader2 size={compact ? 12 : 13} className="animate-spin" />
          {loadingMessage}
        </div>
      ) : error ? (
        <div
          className={`px-2 py-3 ${
            compact ? 'text-[11px] text-red-300' : 'text-xs text-red-300'
          }`}
        >
          {error}
        </div>
      ) : rows.length === 0 ? (
        <div
          className={`px-2 py-3 leading-relaxed text-slate-400 ${
            compact ? 'text-[11px]' : 'text-xs'
          }`}
        >
          {emptyMessage}
        </div>
      ) : (
        <div className={`flex flex-col ${compact ? '' : 'gap-0.5'}`}>
          {rows.map((row) => {
            const isCursor = row.key === cursorKey;
            const isSelected = isRowSelected(row);
            const cursorAttrs = {
              'data-spec-cursor': isCursor ? 'true' : undefined,
              'data-tasks-cursor': isCursor ? 'true' : undefined,
            };
            const selectedAttrs = {
              'data-spec-selected': isSelected ? 'true' : undefined,
              'data-task-selected':
                row.kind === 'task' && isSelected ? 'true' : undefined,
            };

            if (row.kind === 'section') {
              const label = formatSpecDisplayName(row.section.name) || row.section.name;
              const showCursor = isCursor && listActive;
              const gitStatus = resolvePathGitStatus(
                `.spec/${row.section.name}`,
                gitLookup,
                'directory',
              );
              const statusVisual = getGitStatusVisual(gitStatus);
              const statusTextClass = gitStatus
                ? `${statusVisual.textClass} hover:bg-white/5`
                : 'text-slate-200 hover:bg-white/5';
              return (
                <div
                  key={row.key}
                  ref={(node) => registerRow(row.key, node)}
                  role="treeitem"
                  aria-expanded={row.expanded}
                  aria-selected={isSelected}
                  {...cursorAttrs}
                  {...selectedAttrs}
                  title={
                    gitStatus ? `${label} — ${GIT_STATUS_LABELS[gitStatus]}` : label
                  }
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => onRowClick(row, event)}
                  className={
                    compact
                      ? `flex cursor-pointer select-none items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition ${
                          isSelected
                            ? 'bg-[#314d82] text-white'
                            : showCursor
                              ? 'bg-[#2e436e] text-white'
                              : statusTextClass
                        } ${showCursor ? 'ring-1 ring-inset ring-blue-400/70' : ''}`
                      : `flex cursor-pointer select-none items-center gap-1.5 rounded px-1.5 py-1 text-[12px] transition ${
                          isSelected
                            ? listActive
                              ? 'bg-[#314d82] text-white'
                              : 'bg-[#393b40] text-slate-100'
                            : showCursor
                              ? 'bg-[#2e436e] text-white ring-1 ring-inset ring-blue-400/70'
                              : isCursor
                                ? 'bg-[#393b40] text-slate-100'
                                : statusTextClass
                        }`
                  }
                >
                  {row.expanded ? (
                    <ChevronDown size={12} className="shrink-0 text-slate-400" />
                  ) : (
                    <ChevronRight size={12} className="shrink-0 text-slate-400" />
                  )}
                  {row.expanded ? (
                    <FolderOpen
                      size={compact ? 12 : 13}
                      className="shrink-0 text-blue-400"
                    />
                  ) : (
                    <Folder
                      size={compact ? 12 : 13}
                      className="shrink-0 text-blue-400"
                    />
                  )}
                  <span
                    className={`min-w-0 flex-1 truncate font-semibold ${
                      compact ? 'text-[11px]' : 'text-[12px]'
                    }`}
                  >
                    <HighlightedText text={label} query={searchQuery} />
                  </span>
                  {isSelected && compact && (
                    <Check size={11} className="shrink-0 text-emerald-300" />
                  )}
                  {row.count > 0 && (
                    <span
                      className={`shrink-0 rounded bg-white/5 px-1 tabular-nums text-slate-400 ${
                        compact ? 'text-[9px]' : 'text-[10px]'
                      }`}
                    >
                      {row.count}
                    </span>
                  )}
                </div>
              );
            }

            if (row.kind === 'file') {
              const showCursor = isCursor && listActive;
              const filePath = formatSpecPath(row.file.relativePath);
              const gitStatus = resolvePathGitStatus(
                `.spec/${row.file.relativePath}`,
                gitLookup,
                'file',
              );
              const statusVisual = getGitStatusVisual(gitStatus);
              const statusTextClass = gitStatus
                ? `${statusVisual.textClass} hover:bg-white/5`
                : 'text-slate-300 hover:bg-white/5 hover:text-white';
              const fileBg = isSelected
                ? compact
                  ? 'bg-[#314d82] text-white'
                  : listActive
                    ? 'bg-[#314d82] text-white'
                    : 'bg-[#393b40] text-slate-100'
                : compact
                  ? showCursor
                    ? 'bg-[#2e436e] text-white'
                    : statusTextClass
                  : showCursor
                    ? 'bg-[#2e436e] text-white'
                    : isCursor
                      ? 'bg-[#393b40] text-slate-100'
                      : statusTextClass;
              return (
                <div
                  key={row.key}
                  ref={(node) => registerRow(row.key, node)}
                  role="treeitem"
                  aria-expanded={row.hasChildren ? row.expanded : undefined}
                  aria-selected={isSelected}
                  {...cursorAttrs}
                  {...selectedAttrs}
                  title={
                    gitStatus ? `${filePath} — ${GIT_STATUS_LABELS[gitStatus]}` : filePath
                  }
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => onRowClick(row, event)}
                  className={`relative flex cursor-pointer select-none items-center gap-1.5 rounded text-left transition ${fileBg} ${
                    compact
                      ? 'ml-3 py-0.5 pl-4 pr-1.5'
                      : 'py-1 pl-8 pr-2 text-[12px]'
                  } ${showCursor ? 'ring-1 ring-inset ring-blue-400/70' : ''}`}
                >
                  <span
                    aria-hidden="true"
                    className={`pointer-events-none absolute top-0 h-full w-px bg-slate-700/70 ${
                      compact ? 'left-0' : 'left-3'
                    }`}
                  />
                  <span
                    aria-hidden="true"
                    className={`pointer-events-none absolute top-1/2 h-px w-3 bg-slate-700/70 ${
                      compact ? 'left-0' : 'left-3'
                    }`}
                  />
                  {compact ? (
                    <span className="flex h-3 w-3 shrink-0 items-center justify-center">
                      {row.hasChildren &&
                        (row.expanded ? (
                          <ChevronDown size={10} className="text-slate-400" />
                        ) : (
                          <ChevronRight size={10} className="text-slate-400" />
                        ))}
                    </span>
                  ) : (
                    <span className="flex h-3 w-3 shrink-0 items-center justify-center">
                      {row.hasChildren &&
                        (row.expanded ? (
                          <ChevronDown size={11} className="text-slate-400" />
                        ) : (
                          <ChevronRight size={11} className="text-slate-400" />
                        ))}
                    </span>
                  )}
                  <FileText
                    size={12}
                    className={`shrink-0 ${
                      compact && (isSelected || showCursor)
                        ? 'text-blue-300'
                        : 'text-blue-400/80'
                    }`}
                  />
                  {compact ? (
                    <span className="min-w-0 flex-1">
                      <span
                        className={`block truncate text-[11px] font-medium leading-4 ${
                          statusVisual.strike ? 'line-through' : ''
                        }`}
                      >
                        <HighlightedText text={row.file.title} query={searchQuery} />
                      </span>
                      {row.file.description && (
                        <span className="block truncate text-[10px] leading-4 text-slate-500">
                          <HighlightedText
                            text={row.file.description}
                            query={searchQuery}
                          />
                        </span>
                      )}
                    </span>
                  ) : (
                    <span
                      className={`min-w-0 flex-1 truncate font-medium ${
                        statusVisual.strike ? 'line-through' : ''
                      }`}
                    >
                      <HighlightedText text={row.file.title} query={searchQuery} />
                    </span>
                  )}
                  {isSelected && compact && (
                    <Check size={11} className="shrink-0 text-emerald-300" />
                  )}
                  {row.count > 0 && (
                    <span
                      className={`shrink-0 rounded bg-white/5 px-1 tabular-nums text-slate-400 ${
                        compact ? 'text-[9px]' : 'text-[10px]'
                      }`}
                    >
                      {row.count}
                    </span>
                  )}
                </div>
              );
            }

            if (row.kind === 'unbound') {
              const showCursor = isCursor && listActive;
              return (
                <div
                  key={row.key}
                  ref={(node) => registerRow(row.key, node)}
                  role="treeitem"
                  aria-expanded={row.expanded}
                  {...cursorAttrs}
                  data-spec-unbound="true"
                  title="Без привязки"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => onRowClick(row, event)}
                  className={`mt-1 cursor-pointer select-none ${
                    compact
                      ? `flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition ${
                          showCursor
                            ? 'bg-[#2e436e] text-white ring-1 ring-inset ring-blue-400/70'
                            : 'text-slate-200 hover:bg-white/5'
                        }`
                      : `flex items-center gap-1.5 rounded px-1.5 py-1 text-[12px] transition ${
                          showCursor
                            ? 'bg-[#2e436e] text-white ring-1 ring-inset ring-blue-400/70'
                            : isCursor
                              ? 'bg-[#393b40] text-slate-100'
                              : 'text-slate-200 hover:bg-white/5'
                        }`
                  }`}
                >
                  {row.expanded ? (
                    <ChevronDown size={12} className="shrink-0 text-slate-400" />
                  ) : (
                    <ChevronRight size={12} className="shrink-0 text-slate-400" />
                  )}
                  <Inbox
                    size={compact ? 12 : 13}
                    className={`shrink-0 ${compact ? '' : 'text-slate-400'}`}
                  />
                  <span className="min-w-0 flex-1 truncate font-semibold">
                    Без привязки
                  </span>
                  <span
                    className={`shrink-0 rounded bg-white/5 px-1 tabular-nums text-slate-400 ${
                      compact ? 'text-[9px]' : 'text-[10px]'
                    }`}
                  >
                    {row.count}
                  </span>
                </div>
              );
            }

            if (row.kind === 'task-group') {
              const showCursor = isCursor && listActive;
              return (
                <div
                  key={row.key}
                  ref={(node) => registerRow(row.key, node)}
                  role="treeitem"
                  aria-expanded={row.expanded}
                  {...cursorAttrs}
                  data-spec-task-group={row.group}
                  title={row.label}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => onRowClick(row, event)}
                  className={`mt-1 cursor-pointer select-none ${
                    compact
                      ? `flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition ${
                          showCursor
                            ? 'bg-[#2e436e] text-white ring-1 ring-inset ring-blue-400/70'
                            : 'text-slate-200 hover:bg-white/5'
                        }`
                      : `flex items-center gap-1.5 rounded px-1.5 py-1 text-[12px] transition ${
                          showCursor
                            ? 'bg-[#2e436e] text-white ring-1 ring-inset ring-blue-400/70'
                            : isCursor
                              ? 'bg-[#393b40] text-slate-100'
                              : 'text-slate-200 hover:bg-white/5'
                        }`
                  }`}
                >
                  {row.expanded ? (
                    <ChevronDown size={12} className="shrink-0 text-slate-400" />
                  ) : (
                    <ChevronRight size={12} className="shrink-0 text-slate-400" />
                  )}
                  {row.group === 'done' ? (
                    <Check
                      size={compact ? 12 : 13}
                      className={`shrink-0 ${compact ? '' : 'text-emerald-400'}`}
                    />
                  ) : (
                    <ListTodo
                      size={compact ? 12 : 13}
                      className={`shrink-0 ${compact ? '' : 'text-amber-400'}`}
                    />
                  )}
                  <span className="min-w-0 flex-1 truncate font-semibold">
                    {row.label}
                  </span>
                  <span
                    className={`shrink-0 rounded bg-white/5 px-1 tabular-nums text-slate-400 ${
                      compact ? 'text-[9px]' : 'text-[10px]'
                    }`}
                  >
                    {row.count}
                  </span>
                </div>
              );
            }

            // Задача.
            const done = row.task.status === 'done';
            const inProgress = row.task.status === 'in-progress';
            const executingSession = row.task.executingSession ?? null;
            // Приоритет индикаторов: `done` основной папки → скрыт, активный
            // прогон (in-progress) → «В работе», иначе — «Готово в ветке».
            const worktreeDone =
              !done && !inProgress && row.task.worktreeDone ? row.task.worktreeDone : null;
            const worktreeDoneSessionTitle = worktreeDone
              ? worktreeDone.sessionTitle || worktreeDone.sessionId
              : '';
            const worktreeDoneTitle = worktreeDone
              ? `Готово в отдельной ветке ${worktreeDone.branch}: выполнила AI-сессия «${worktreeDoneSessionTitle}» (${worktreeDone.sessionId}). Ветка ещё не вмержена. Открыть сессию.`
              : '';
            const statusDescription = (status: ProjectTask['status']) =>
              `Статус: ${TASK_STATUS_LABELS[status]}${
                worktreeDone
                  ? `; готово в отдельной ветке ${worktreeDone.branch} (сессия «${worktreeDoneSessionTitle}»)`
                  : ''
              }`;
            const label = row.task.title || row.task.id;
            const showCursor = isCursor && listActive;
            const isExplorerSelected =
              explorerSelectedPath !== null && row.task.path === explorerSelectedPath;
            const isOpenedInEditor =
              openedFilePath !== null && row.task.path === openedFilePath;
            // Приоритет подсветки в полном списке: выбор в самом дереве задач
            // (`isSelected`) → выбор файла в обозревателе → файл открыт в редакторе.
            const taskHighlight: 'selected' | 'explorer' | 'opened' | null = compact
              ? null
              : isSelected
                ? 'selected'
                : isExplorerSelected
                  ? 'explorer'
                  : isOpenedInEditor
                    ? 'opened'
                    : null;
            const occurrenceCount = taskOccurrences.counts.get(row.task.id) ?? 1;
            const isDuplicateOccurrence =
              taskHighlight !== null &&
              occurrenceCount > 1 &&
              taskOccurrences.primaryKeys.get(row.task.id) !== row.key;
            const highlightAttr = taskHighlight
              ? `${taskHighlight}${isDuplicateOccurrence ? '-duplicate' : ''}`
              : undefined;
            const gitStatus = resolvePathGitStatus(row.task.path, gitLookup, 'file');
            const statusVisual = getGitStatusVisual(gitStatus);
            const showGitStatus =
              Boolean(gitStatus) &&
              !isSelected &&
              taskHighlight === null &&
              !showCursor &&
              (compact || !isCursor);
            const labelStatusClass = !done && showGitStatus ? statusVisual.textClass : '';
            const labelStrike = showGitStatus && statusVisual.strike;
            const indent = compact
              ? row.depth === 0
                ? 8
                : row.depth === 1
                  ? 28
                  : 52
              : row.depth === 0
                ? 4
                : row.depth === 1
                  ? 32
                  : 56;
            const taskBg = compact
              ? isSelected
                ? 'bg-[#5b4720] text-white'
                : showCursor
                  ? 'bg-[#2e436e] text-white'
                  : 'text-slate-300 hover:bg-white/5 hover:text-white'
              : taskHighlight === 'selected'
                ? isDuplicateOccurrence
                  ? listActive
                    ? 'bg-[#283c63] text-slate-200'
                    : 'bg-[#30343a] text-slate-300'
                  : listActive
                    ? 'bg-[#314d82] text-white'
                    : 'bg-[#393b40] text-slate-100'
                : taskHighlight === 'explorer'
                  ? isDuplicateOccurrence
                    ? 'bg-[#234a40] text-emerald-50'
                    : 'bg-[#2b6a57] text-white'
                  : taskHighlight === 'opened'
                    ? isDuplicateOccurrence
                      ? 'bg-[#3a2f59] text-violet-50'
                      : 'bg-[#4c3b7a] text-white'
                    : showCursor
                      ? 'bg-[#2e436e] text-white'
                      : isCursor
                        ? 'bg-[#393b40] text-slate-100'
                        : 'text-slate-300 hover:bg-white/5 hover:text-white';
            const createdExact = formatTaskDateExact(row.task.createdAt);
            const updatedExact = formatTaskDateExact(row.task.updatedAt);
            return (
              <div
                key={row.key}
                ref={(node) => registerRow(row.key, node)}
                role="treeitem"
                aria-selected={isSelected}
                {...cursorAttrs}
                {...selectedAttrs}
                data-task-row="true"
                data-task-id={row.task.id}
                data-task-status={row.task.status}
                data-task-executing-session={executingSession?.id ?? undefined}
                data-task-worktree-done={worktreeDone ? 'true' : undefined}
                data-task-worktree-done-session={worktreeDone?.sessionId ?? undefined}
                data-spec-task-id={row.task.id}
                data-task-highlight={highlightAttr}
                title={
                  (gitStatus
                    ? `${label}\n${row.task.path} — ${GIT_STATUS_LABELS[gitStatus]}`
                    : `${label}\n${row.task.path}`) +
                  `\n${statusDescription(row.task.status)}` +
                  (createdExact ? `\nСоздана: ${createdExact}` : '') +
                  (updatedExact ? `\nИзменена: ${updatedExact}` : '') +
                  (inProgress && executingSession
                    ? `\nin-progress: AI-сессия «${executingSession.title || executingSession.id}» (${executingSession.id})`
                    : '') +
                  (worktreeDone
                    ? `\n${worktreeDoneTitle}`
                    : '')
                }
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => onRowClick(row, event)}
                onContextMenu={
                  onRowContextMenu
                    ? (event) => onRowContextMenu(row, event)
                    : undefined
                }
                style={{ paddingLeft: indent }}
                className={`relative flex cursor-pointer select-none items-center rounded text-left transition ${
                  compact ? 'gap-1.5 py-0.5 pr-1.5' : 'gap-1.5 py-1 pr-2 text-[12px]'
                } ${taskBg} ${
                  showCursor ? 'ring-1 ring-inset ring-blue-400/70' : ''
                }`}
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
                      className={`pointer-events-none absolute top-1/2 h-px w-3 bg-slate-700/70 ${
                        row.depth === 1 ? 'left-3' : 'left-[38px]'
                      }`}
                    />
                  </>
                )}
                {compact ? (
                  <>
                    <ListTodo
                      size={12}
                      className={`shrink-0 ${
                        isSelected ? 'text-amber-200' : 'text-amber-400/90'
                      }`}
                    />
                    <span
                      className={`shrink-0 rounded border px-1 text-[9px] font-semibold tabular-nums ${priorityToneClass(
                        row.task.priority,
                      )}`}
                      title={`Приоритет ${row.task.priority} из 10`}
                    >
                      {row.task.priority}
                    </span>
                    <span
                      className={`min-w-0 flex-1 truncate text-[11px] font-medium leading-4 ${
                        done ? 'text-slate-500' : labelStatusClass
                      } ${labelStrike ? 'line-through' : ''}`}
                    >
                      <HighlightedText text={label} query={searchQuery} />
                    </span>
                    <TaskDateMeta task={row.task} variant="compact" />
                    <span
                      title={statusDescription(row.task.status)}
                      className={`shrink-0 rounded border px-1 text-[9px] font-medium ${taskStatusToneClass(
                        row.task.status,
                      )}`}
                    >
                      {TASK_STATUS_SHORT_LABELS[row.task.status]}
                    </span>
                    {inProgress && executingSession && onTaskOpenSession && (
                      <button
                        type="button"
                        data-task-open-session={executingSession.id}
                        title={`Открыть AI-сессию «${executingSession.title || executingSession.id}», которая выполняет задачу`}
                        tabIndex={-1}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={(event) => {
                          event.stopPropagation();
                          onTaskOpenSession(row.task);
                        }}
                        className="inline-flex shrink-0 items-center rounded p-0.5 text-sky-300 transition hover:bg-sky-500/25 hover:text-white"
                      >
                        <Loader2 size={10} className="animate-spin" />
                      </button>
                    )}
                    {worktreeDone &&
                      (onTaskOpenSession ? (
                        <button
                          type="button"
                          data-task-open-session={worktreeDone.sessionId}
                          data-task-worktree-done="true"
                          data-task-worktree-done-session={worktreeDone.sessionId}
                          title={worktreeDoneTitle}
                          aria-label={`Готово в отдельной ветке ${worktreeDone.branch}: открыть AI-сессию`}
                          tabIndex={-1}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={(event) => {
                            event.stopPropagation();
                            onTaskOpenSession(row.task);
                          }}
                          className="inline-flex shrink-0 items-center gap-0.5 rounded border border-emerald-400/60 bg-violet-500/20 p-0.5 text-emerald-200 transition hover:bg-emerald-500/30 hover:text-white"
                        >
                          <GitBranch size={10} className="shrink-0 text-violet-300" />
                          <Check size={8} className="shrink-0 text-emerald-300" />
                        </button>
                      ) : (
                        <span
                          data-task-worktree-done="true"
                          data-task-worktree-done-session={worktreeDone.sessionId}
                          title={worktreeDoneTitle}
                          className="inline-flex shrink-0 items-center gap-0.5 text-emerald-300"
                        >
                          <GitBranch size={10} className="shrink-0 text-violet-300" />
                          <Check size={8} className="shrink-0 text-emerald-300" />
                        </span>
                      ))}
                    {row.task.worktree && (
                      <span
                        title="Выполнять в отдельной ветке (worktree)"
                        className="shrink-0 text-violet-300"
                      >
                        <GitBranch size={11} />
                      </span>
                    )}
                    {isSelected && (
                      <Check size={11} className="shrink-0 text-emerald-300" />
                    )}
                  </>
                ) : (
                  <>
                    <TaskCheckbox
                      status={row.task.status}
                      onToggle={() => onTaskToggleStatus?.(row.task)}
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
                        done ? 'text-slate-500' : labelStatusClass
                      } ${labelStrike ? 'line-through' : ''}`}
                    >
                      <HighlightedText text={label} query={searchQuery} />
                    </span>
                    <TaskDateMeta task={row.task} variant="full" />
                    {inProgress &&
                      (executingSession && onTaskOpenSession ? (
                        <button
                          type="button"
                          data-task-open-session={executingSession.id}
                          title={`in-progress: выполняет AI-сессия «${executingSession.title || executingSession.id}» (${executingSession.id}). Открыть сессию.`}
                          tabIndex={-1}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={(event) => {
                            event.stopPropagation();
                            onTaskOpenSession(row.task);
                          }}
                          className="inline-flex max-w-[160px] shrink-0 items-center gap-1 rounded border border-sky-400/60 bg-sky-500/20 px-1 py-0.5 text-[10px] font-medium text-sky-100 transition hover:bg-sky-500/35 hover:text-white"
                        >
                          <Loader2 size={10} className="shrink-0 animate-spin" />
                          <span className="truncate">
                            in-progress · {executingSession.title || executingSession.id}
                          </span>
                        </button>
                      ) : (
                        <span
                          title={statusDescription(row.task.status)}
                          className={`shrink-0 rounded border px-1 text-[9px] font-medium ${taskStatusToneClass(
                            row.task.status,
                          )}`}
                        >
                          {TASK_STATUS_SHORT_LABELS[row.task.status]}
                        </span>
                      ))}
                    {row.task.status !== 'done' && !inProgress && (
                      <span
                        title={statusDescription(row.task.status)}
                        className={`shrink-0 rounded border px-1 text-[9px] font-medium ${taskStatusToneClass(
                          row.task.status,
                        )}`}
                      >
                        {TASK_STATUS_SHORT_LABELS[row.task.status]}
                      </span>
                    )}
                    {worktreeDone &&
                      (onTaskOpenSession ? (
                        <button
                          type="button"
                          data-task-open-session={worktreeDone.sessionId}
                          data-task-worktree-done="true"
                          data-task-worktree-done-session={worktreeDone.sessionId}
                          title={worktreeDoneTitle}
                          tabIndex={-1}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={(event) => {
                            event.stopPropagation();
                            onTaskOpenSession(row.task);
                          }}
                          className="inline-flex max-w-[190px] shrink-0 items-center gap-1 rounded border border-emerald-400/60 bg-violet-600/20 px-1 py-0.5 text-[10px] font-medium text-emerald-100 transition hover:bg-emerald-500/30 hover:text-white"
                        >
                          <GitBranch size={10} className="shrink-0 text-violet-300" />
                          <Check size={9} className="shrink-0 text-emerald-300" />
                          <span className="truncate">
                            Готово в ветке · {worktreeDoneSessionTitle}
                          </span>
                        </button>
                      ) : (
                        <span
                          data-task-worktree-done="true"
                          data-task-worktree-done-session={worktreeDone.sessionId}
                          title={worktreeDoneTitle}
                          className="inline-flex max-w-[190px] shrink-0 items-center gap-1 rounded border border-emerald-400/60 bg-violet-600/20 px-1 py-0.5 text-[10px] font-medium text-emerald-100"
                        >
                          <GitBranch size={10} className="shrink-0 text-violet-300" />
                          <Check size={9} className="shrink-0 text-emerald-300" />
                          <span className="truncate">
                            Готово в ветке · {worktreeDoneSessionTitle}
                          </span>
                        </span>
                      ))}
                    {row.task.worktree && (
                      <span
                        title="Выполнять в отдельной ветке (worktree)"
                        className="shrink-0 text-violet-300"
                      >
                        <GitBranch size={11} />
                      </span>
                    )}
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
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
