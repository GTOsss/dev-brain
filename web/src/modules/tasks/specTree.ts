import type {
  ProjectSpecFile,
  ProjectSpecSection,
  ProjectTask,
} from '@/shared/types';
import { resolveSpecLink } from '@/modules/spec/links';
import { compareTasksByPriority, sortTasks, type TaskSort } from './taskView';

export type SpecTreeView = 'all' | 'spec' | 'tasks';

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

export type SpecTreeRow =
  | SpecTreeSectionRow
  | SpecTreeFileRow
  | SpecTreeUnboundRow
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

  for (const list of sectionTasks.values()) list.sort(compareTasksByPriority);
  for (const list of fileTasks.values()) list.sort(compareTasksByPriority);
  unboundTasks.sort(compareTasksByPriority);
  return { sectionTasks, fileTasks, unboundTasks };
}

export interface BuildSpecTreeRowsOptions {
  sections: ProjectSpecSection[];
  /** Задачи для отображения (уже отфильтрованные по статусу/поиску). */
  tasks?: ProjectTask[];
  view: SpecTreeView;
  /** `true`, если узел свёрнут; по умолчанию все узлы раскрыты. */
  isCollapsed?: (key: string) => boolean;
  searchActive?: boolean;
  /** Сортировка плоского списка задач в режиме `tasks`. */
  sort?: TaskSort;
  /** Дополнительный фильтр файлов спецификации (например, Speed Search). */
  fileFilter?: (section: ProjectSpecSection, file: ProjectSpecFile) => boolean;
  /** Скрывать разделы/файлы без задач при активном поиске (панель задач). */
  hideEmptyOnSearch?: boolean;
}

/**
 * Единая модель строк дерева/списка спецификации и задач для `SpecPicker` и
 * `TasksPanel`: в режиме `all` — дерево `.spec/` с задачами под узлами и
 * группой «Без привязки», в режиме `tasks` — плоский список задач.
 */
export function buildSpecTreeRows(options: BuildSpecTreeRowsOptions): SpecTreeRow[] {
  const {
    sections,
    tasks = [],
    view,
    isCollapsed = () => false,
    searchActive = false,
    sort = 'priority',
    fileFilter,
    hideEmptyOnSearch = false,
  } = options;

  if (view === 'tasks') {
    return sortTasks(tasks, sort).map((task) => ({
      kind: 'task' as const,
      key: taskRowKey('list', task.id),
      task,
      depth: 0,
      parentKey: '',
    }));
  }

  const rows: SpecTreeRow[] = [];

  if (view === 'spec') {
    for (const section of sections) {
      const files = section.files.filter(
        (file) => !fileFilter || fileFilter(section, file),
      );
      if (searchActive && files.length === 0) continue;
      const sKey = sectionRowKey(section.name);
      const sExpanded = searchActive || !isCollapsed(sKey);
      rows.push({
        kind: 'section',
        key: sKey,
        section,
        expanded: sExpanded,
        count: files.length,
        parentKey: '',
      });
      if (!sExpanded) continue;
      for (const file of files) {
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

  const { sectionTasks, fileTasks, unboundTasks } = groupTreeTasks(tasks, sections);

  for (const section of sections) {
    const sectionTaskList = sectionTasks.get(section.name) ?? [];
    const fileEntries: Array<{ file: ProjectSpecFile; list: ProjectTask[] }> = [];
    for (const file of section.files) {
      const list = fileTasks.get(file.relativePath) ?? [];
      const matchesFilter = !fileFilter || fileFilter(section, file);
      const includeFile =
        (matchesFilter || list.length > 0) &&
        (!searchActive || !hideEmptyOnSearch || list.length > 0);
      if (includeFile) fileEntries.push({ file, list });
    }

    const subtreeIds = new Set<string>();
    for (const task of sectionTaskList) subtreeIds.add(task.id);
    for (const entry of fileEntries) {
      for (const task of entry.list) subtreeIds.add(task.id);
    }
    if (searchActive && subtreeIds.size === 0 && fileEntries.length === 0) continue;

    const sKey = sectionRowKey(section.name);
    const sExpanded = searchActive || !isCollapsed(sKey);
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
      if (searchActive && hideEmptyOnSearch && list.length === 0) continue;
      const fKey = fileRowKey(file.relativePath);
      const hasChildren = list.length > 0;
      const fExpanded = hasChildren && (searchActive || !isCollapsed(fKey));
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
    const expanded = searchActive || !isCollapsed(UNBOUND_KEY);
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
