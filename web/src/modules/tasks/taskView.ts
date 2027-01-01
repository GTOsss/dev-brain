import { TASK_STATUSES, type ProjectTask, type TaskStatus } from '@/shared/types';

export type TaskSort = 'created' | 'priority';
/** Набор активных статусов фильтра; пустой массив — все статусы. */
export type TaskStatusFilter = TaskStatus[];

/** Приводит значение фильтра (массив или старое строковое значение) к набору статусов. */
export function normalizeTaskStatusFilter(value: unknown): TaskStatusFilter {
  if (value === undefined || value === null || value === 'all') return [];
  if (Array.isArray(value)) {
    const selected = new Set<TaskStatus>();
    for (const item of value) {
      if (TASK_STATUSES.includes(item as TaskStatus)) selected.add(item as TaskStatus);
    }
    return TASK_STATUSES.filter((status) => selected.has(status));
  }
  if (TASK_STATUSES.includes(value as TaskStatus)) return [value as TaskStatus];
  return [];
}

export function toggleTaskStatusFilter(
  filter: TaskStatusFilter,
  status: TaskStatus,
): TaskStatusFilter {
  const next = filter.includes(status)
    ? filter.filter((item) => item !== status)
    : [...filter, status];
  return normalizeTaskStatusFilter(next);
}

export function filterTasksByStatus(
  tasks: ProjectTask[],
  filter: TaskStatusFilter,
): ProjectTask[] {
  if (filter.length === 0) return tasks;
  const active = new Set(filter);
  return tasks.filter((task) => active.has(task.status));
}

export function taskStatusToneClass(status: TaskStatus): string {
  if (status === 'done') return 'border-emerald-500/50 bg-emerald-950/30 text-emerald-200';
  if (status === 'in-progress') return 'border-sky-500/60 bg-sky-950/40 text-sky-200';
  if (status === 'ready') return 'border-blue-500/50 bg-blue-950/30 text-blue-200';
  return 'border-amber-500/50 bg-amber-950/30 text-amber-200';
}

/** Задача сейчас выполняется AI-сессией (эффективный статус «В работе»). */
export function isTaskInProgress(task: ProjectTask): boolean {
  return task.status === 'in-progress';
}

export function compareTasksByPriority(a: ProjectTask, b: ProjectTask): number {
  if (b.priority !== a.priority) return b.priority - a.priority;
  const dateDiff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
  if (dateDiff !== 0) return dateDiff;
  return a.id.localeCompare(b.id);
}

export function sortTasks(tasks: ProjectTask[], sort: TaskSort): ProjectTask[] {
  const list = [...tasks];
  if (sort === 'priority') return list.sort(compareTasksByPriority);
  return list.sort((a, b) => {
    const dateDiff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    if (dateDiff !== 0) return dateDiff;
    return a.id.localeCompare(b.id);
  });
}

export function priorityToneClass(priority: number): string {
  if (priority >= 8) return 'border-red-500/50 bg-red-950/40 text-red-200';
  if (priority >= 5) return 'border-amber-500/50 bg-amber-950/30 text-amber-200';
  return 'border-slate-600 bg-white/5 text-slate-300';
}

export function formatTaskDate(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
