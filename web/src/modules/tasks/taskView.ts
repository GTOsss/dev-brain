import { TASK_STATUSES, type ProjectTask, type TaskStatus } from '@/shared/types';

export type TaskSort = 'created' | 'updated' | 'priority';
const TASK_SORT_VALUES: readonly TaskSort[] = ['created', 'updated', 'priority'];

/** Валидирует значение сортировки задач (неизвестное → null). */
export function normalizeTaskSort(value: unknown): TaskSort | null {
  return typeof value === 'string' && (TASK_SORT_VALUES as readonly string[]).includes(value)
    ? (value as TaskSort)
    : null;
}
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

/** Метка времени даты задачи; отсутствующая/невалидная дата → 0 (для сортировки). */
export function taskDateSortValue(iso: string | null | undefined): number {
  if (!iso) return 0;
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : 0;
}

function compareTasksByCreated(a: ProjectTask, b: ProjectTask): number {
  const dateDiff = taskDateSortValue(b.createdAt) - taskDateSortValue(a.createdAt);
  if (dateDiff !== 0) return dateDiff;
  return a.id.localeCompare(b.id);
}

export function compareTasksByUpdated(a: ProjectTask, b: ProjectTask): number {
  const updatedDiff = taskDateSortValue(b.updatedAt) - taskDateSortValue(a.updatedAt);
  if (updatedDiff !== 0) return updatedDiff;
  const createdDiff = taskDateSortValue(b.createdAt) - taskDateSortValue(a.createdAt);
  if (createdDiff !== 0) return createdDiff;
  return a.id.localeCompare(b.id);
}

export function compareTasksByPriority(a: ProjectTask, b: ProjectTask): number {
  if (b.priority !== a.priority) return b.priority - a.priority;
  const dateDiff = taskDateSortValue(b.createdAt) - taskDateSortValue(a.createdAt);
  if (dateDiff !== 0) return dateDiff;
  return a.id.localeCompare(b.id);
}

export function compareTasks(a: ProjectTask, b: ProjectTask, sort: TaskSort): number {
  if (sort === 'priority') return compareTasksByPriority(a, b);
  if (sort === 'updated') return compareTasksByUpdated(a, b);
  return compareTasksByCreated(a, b);
}

export function sortTasks(tasks: ProjectTask[], sort: TaskSort): ProjectTask[] {
  return [...tasks].sort((a, b) => compareTasks(a, b, sort));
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

/** Точная дата и время задачи с секундами (для tooltip), локаль ru-RU. */
export function formatTaskDateExact(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function ruTimeUnit(value: number, one: string, few: string, many: string): string {
  const mod10 = value % 10;
  const mod100 = value % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

function isSameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** Относительное время для дат в пределах текущих локальных суток; иначе пустая строка. */
export function formatTaskTimeRelative(
  iso: string | null | undefined,
  nowMs: number,
): string {
  if (!iso) return '';
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  const now = new Date(nowMs);
  if (!isSameLocalDay(date, now)) return '';
  const diffMs = Math.max(0, nowMs - timestamp);
  const totalSeconds = Math.floor(diffMs / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds} ${ruTimeUnit(totalSeconds, 'секунду', 'секунды', 'секунд')} назад`;
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    return `${totalMinutes} ${ruTimeUnit(totalMinutes, 'минуту', 'минуты', 'минут')} назад`;
  }
  const totalHours = Math.floor(totalMinutes / 60);
  return `${totalHours} ${ruTimeUnit(totalHours, 'час', 'часа', 'часов')} назад`;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** Компактная абсолютная дата: `dd.mm` в текущем году, `dd.mm.yy` в другом. */
export function formatTaskDateCompact(
  iso: string | null | undefined,
  nowMs: number,
): string {
  if (!iso) return '';
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  const now = new Date(nowMs);
  const base = `${pad2(date.getDate())}.${pad2(date.getMonth() + 1)}`;
  if (date.getFullYear() === now.getFullYear()) return base;
  return `${base}.${pad2(date.getFullYear() % 100)}`;
}

/** Дата для списка: относительная для сегодняшних, компактная абсолютная для остальных. */
export function formatTaskDateShort(iso: string | null | undefined, nowMs: number): string {
  return formatTaskTimeRelative(iso, nowMs) || formatTaskDateCompact(iso, nowMs);
}
