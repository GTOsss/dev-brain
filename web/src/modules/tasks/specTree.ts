import type {
  ProjectSpecFile,
  ProjectSpecSection,
  ProjectTask,
} from '@/shared/types';
import { TASK_STATUS_LABELS } from '@/shared/types';
import { formatSpecDisplayName } from '@/shared/specPaths';
import { resolveSpecLink } from '@/modules/spec/links';
import type { SpecViewMode } from '@/modules/spec/view';
import { compareTasks, sortTasks, type TaskSort } from './taskView';

export const UNBOUND_KEY = 'unbound';

export function sectionRowKey(sectionName: string): string {
  return `section:${sectionName}`;
}

export function fileRowKey(relativePath: string): string {
  return `file:${relativePath}`;
}

export function taskRowKey(scope: string, taskId: string): string {
  return `task:${scope}:${taskId}`;
}

export type TaskListGroup = 'active' | 'done';

export function taskGroupRowKey(group: TaskListGroup): string {
  return `task-group:${group}`;
}

export interface SpecTreeSectionRow {
  kind: 'section';
  key: string;
  section: ProjectSpecSection;
  expanded: boolean;
  count: number;
  parentKey: '';
}

export interface SpecTreeFileRow {
  kind: 'file';
  key: string;
  section: ProjectSpecSection;
  file: ProjectSpecFile;
  expanded: boolean;
  hasChildren: boolean;
  count: number;
  parentKey: string;
}

export interface SpecTreeUnboundRow {
  kind: 'unbound';
  key: string;
  expanded: boolean;
  count: number;
  parentKey: '';
}

export interface SpecTreeTaskRow {
  kind: 'task';
  key: string;
  task: ProjectTask;
  depth: number;
  parentKey: string;
}

export interface SpecTreeTaskGroupRow {
  kind: 'task-group';
  key: string;
  group: TaskListGroup;
  label: string;
  expanded: boolean;
  count: number;
  parentKey: '';
}

export type SpecTreeRow =
  | SpecTreeSectionRow
  | SpecTreeFileRow
  | SpecTreeUnboundRow
  | SpecTreeTaskGroupRow
  | SpecTreeTaskRow;

export interface GroupedTreeTasks {
  sectionTasks: Map<string, ProjectTask[]>;
  fileTasks: Map<string, ProjectTask[]>;
  unboundTasks: ProjectTask[];
}

/** Раскладывает задачи по разделам/файлам `.spec/`, к которым они привязаны. */
export function groupTreeTasks(
  tasks: ProjectTask[],
  sections: ProjectSpecSection[],
  sort: TaskSort = 'priority',
): GroupedTreeTasks {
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

  for (const list of sectionTasks.values()) list.sort((a, b) => compareTasks(a, b, sort));
  for (const list of fileTasks.values()) list.sort((a, b) => compareTasks(a, b, sort));
  unboundTasks.sort((a, b) => compareTasks(a, b, sort));
  return { sectionTasks, fileTasks, unboundTasks };
}

/**
 * Ключи всех узлов дерева/списка для массового сворачивания/раскрытия
 * (разделы, файлы, «Без привязки» и группы задач).
 */
export function collectSpecTreeKeys(sections: ProjectSpecSection[]): string[] {
  const keys: string[] = [];
  for (const section of sections) {
    keys.push(sectionRowKey(section.name));
    for (const file of section.files) keys.push(fileRowKey(file.relativePath));
  }
  keys.push(UNBOUND_KEY, taskGroupRowKey('active'), taskGroupRowKey('done'));
  return keys;
}

/** Строка поиска (Speed Search) по разделу/файлу спецификации. */
export function specFileSearchHaystack(
  section: ProjectSpecSection,
  file: ProjectSpecFile,
): string {
  return `${section.name} ${formatSpecDisplayName(section.name)} ${file.name} ${formatSpecDisplayName(file.name)} ${file.path} ${file.relativePath} ${file.title} ${file.description}`.toLowerCase();
}

/** Строка поиска (Speed Search) по задаче. */
export function taskSearchHaystack(task: ProjectTask): string {
  const session = task.executingSession;
  const worktreeDone =
    task.status !== 'done' && task.status !== 'in-progress' ? task.worktreeDone : null;
  return `${task.title} ${task.id} ${task.path} ${task.spec.join(' ')} ${task.status} ${TASK_STATUS_LABELS[task.status]}${session ? ` ${session.title} ${session.id}` : ''}${
    worktreeDone
      ? ` ${worktreeDone.branch} ${worktreeDone.sessionTitle} ${worktreeDone.sessionId} готово в ветке выполнено в отдельной ветке worktree done`
      : ''
  }`.toLowerCase();
}

export interface SpecSearchFileMatch {
  section: ProjectSpecSection;
  file: ProjectSpecFile;
}

export interface SpecSearchMatches {
  files: SpecSearchFileMatch[];
  tasks: ProjectTask[];
}

/** Совпадения Speed Search по метаданным с учётом режима «Всё / Спека / Задачи». */
export function findSpecSearchMatches(
  sections: ProjectSpecSection[],
  tasks: ProjectTask[],
  view: SpecViewMode,
  query: string,
): SpecSearchMatches {
  const needle = query.trim().toLowerCase();
  const files: SpecSearchFileMatch[] = [];
  const matchedTasks: ProjectTask[] = [];
  if (!needle) return { files, tasks: matchedTasks };
  if (view !== 'tasks') {
    for (const section of sections) {
      for (const file of section.files) {
        if (specFileSearchHaystack(section, file).includes(needle)) {
          files.push({ section, file });
        }
      }
    }
  }
  if (view !== 'spec') {
    for (const task of tasks) {
      if (taskSearchHaystack(task).includes(needle)) {
        matchedTasks.push(task);
      }
    }
  }
  return { files, tasks: matchedTasks };
}

/** Подходит ли видимая строка дерева/списка под запрос Speed Search. */
export function specTreeRowMatchesSearch(row: SpecTreeRow, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return false;
  if (row.kind === 'file') {
    return specFileSearchHaystack(row.section, row.file).includes(needle);
  }
  if (row.kind === 'task') {
    return taskSearchHaystack(row.task).includes(needle);
  }
  return false;
}

/**
 * Ключи совпавших строк в порядке дерева/списка. Повторяющиеся строки одной
 * задачи в дереве `all` дают отдельные совпадения.
 */
export function findSpecSearchRowKeys(rows: SpecTreeRow[], query: string): string[] {
  if (!query.trim()) return [];
  return rows
    .filter((row) => specTreeRowMatchesSearch(row, query))
    .map((row) => row.key);
}

/** Ключи родительских узлов строки (от ближайшего родителя вверх). */
export function collectSpecTreeAncestorKeys(
  rows: SpecTreeRow[],
  key: string,
): string[] {
  const parentByKey = new Map(rows.map((row) => [row.key, row.parentKey]));
  const ancestors: string[] = [];
  let parentKey = parentByKey.get(key) ?? '';
  const seen = new Set<string>();
  while (parentKey && !seen.has(parentKey)) {
    seen.add(parentKey);
    ancestors.push(parentKey);
    parentKey = parentByKey.get(parentKey) ?? '';
  }
  return ancestors;
}

export interface BuildSpecTreeRowsOptions {
  sections: ProjectSpecSection[];
  /** Задачи для отображения (уже отфильтрованные по статусу). */
  tasks?: ProjectTask[];
  view: SpecViewMode;
  /** `true`, если узел свёрнут; по умолчанию все узлы раскрыты. */
  isCollapsed?: (key: string) => boolean;
  /** Сортировка задач в списке `tasks` и внутри узлов дерева `all`. */
  sort?: TaskSort;
  /** В режиме `tasks` группировать задачи в «Активные» и «Выполненные». */
  groupTasksByStatus?: boolean;
}

/**
 * Единая модель строк дерева/списка спецификации и задач для `SpecPicker` и
 * `TasksPanel`: в режиме `all` — дерево `.spec/` с задачами под узлами и
 * группой «Без привязки», в режиме `spec` — только дерево `.spec/`,
 * в режиме `tasks` — плоский список задач.
 */
export function buildSpecTreeRows(options: BuildSpecTreeRowsOptions): SpecTreeRow[] {
  const {
    sections,
    tasks = [],
    view,
    isCollapsed = () => false,
    sort = 'priority',
    groupTasksByStatus = false,
  } = options;

  if (view === 'tasks') {
    const sorted = sortTasks(tasks, sort);
    if (!groupTasksByStatus) {
      return sorted.map((task) => ({
        kind: 'task' as const,
        key: taskRowKey('list', task.id),
        task,
        depth: 0,
        parentKey: '',
      }));
    }
    const rows: SpecTreeRow[] = [];
    const groups: Array<{
      group: TaskListGroup;
      label: string;
      list: ProjectTask[];
    }> = [
      {
        group: 'active',
        label: 'Активные',
        list: sorted.filter((task) => task.status !== 'done'),
      },
      {
        group: 'done',
        label: 'Выполненные',
        list: sorted.filter((task) => task.status === 'done'),
      },
    ];
    for (const item of groups) {
      if (item.list.length === 0) continue;
      const key = taskGroupRowKey(item.group);
      const expanded = !isCollapsed(key);
      rows.push({
        kind: 'task-group',
        key,
        group: item.group,
        label: item.label,
        expanded,
        count: item.list.length,
        parentKey: '',
      });
      if (!expanded) continue;
      for (const task of item.list) {
        rows.push({
          kind: 'task',
          key: taskRowKey(`group:${item.group}`, task.id),
          task,
          depth: 1,
          parentKey: key,
        });
      }
    }
    return rows;
  }

  const rows: SpecTreeRow[] = [];

  if (view === 'spec') {
    for (const section of sections) {
      const sKey = sectionRowKey(section.name);
      const sExpanded = !isCollapsed(sKey);
      rows.push({
        kind: 'section',
        key: sKey,
        section,
        expanded: sExpanded,
        count: section.files.length,
        parentKey: '',
      });
      if (!sExpanded) continue;
      for (const file of section.files) {
        rows.push({
          kind: 'file',
          key: fileRowKey(file.relativePath),
          section,
          file,
          expanded: false,
          hasChildren: false,
          count: 0,
          parentKey: sKey,
        });
      }
    }
    return rows;
  }

  const { sectionTasks, fileTasks, unboundTasks } = groupTreeTasks(tasks, sections, sort);

  for (const section of sections) {
    const sectionTaskList = sectionTasks.get(section.name) ?? [];
    const fileEntries: Array<{ file: ProjectSpecFile; list: ProjectTask[] }> = [];
    for (const file of section.files) {
      const list = fileTasks.get(file.relativePath) ?? [];
      fileEntries.push({ file, list });
    }

    const subtreeIds = new Set<string>();
    for (const task of sectionTaskList) subtreeIds.add(task.id);
    for (const entry of fileEntries) {
      for (const task of entry.list) subtreeIds.add(task.id);
    }

    const sKey = sectionRowKey(section.name);
    const sExpanded = !isCollapsed(sKey);
    rows.push({
      kind: 'section',
      key: sKey,
      section,
      expanded: sExpanded,
      count: subtreeIds.size,
      parentKey: '',
    });
    if (!sExpanded) continue;

    for (const task of sectionTaskList) {
      rows.push({
        kind: 'task',
        key: taskRowKey(`section:${section.name}`, task.id),
        task,
        depth: 1,
        parentKey: sKey,
      });
    }

    for (const { file, list } of fileEntries) {
      const fKey = fileRowKey(file.relativePath);
      const hasChildren = list.length > 0;
      const fExpanded = hasChildren && !isCollapsed(fKey);
      rows.push({
        kind: 'file',
        key: fKey,
        section,
        file,
        expanded: fExpanded,
        hasChildren,
        count: list.length,
        parentKey: sKey,
      });
      if (fExpanded) {
        for (const task of list) {
          rows.push({
            kind: 'task',
            key: taskRowKey(`file:${file.relativePath}`, task.id),
            task,
            depth: 2,
            parentKey: fKey,
          });
        }
      }
    }
  }

  if (unboundTasks.length > 0) {
    const expanded = !isCollapsed(UNBOUND_KEY);
    rows.push({
      kind: 'unbound',
      key: UNBOUND_KEY,
      expanded,
      count: unboundTasks.length,
      parentKey: '',
    });
    if (expanded) {
      for (const task of unboundTasks) {
        rows.push({
          kind: 'task',
          key: taskRowKey('unbound', task.id),
          task,
          depth: 1,
          parentKey: UNBOUND_KEY,
        });
      }
    }
  }

  return rows;
}
