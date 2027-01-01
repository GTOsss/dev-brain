import { Clock, Pencil } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ProjectTask } from '@/shared/types';
import {
  formatTaskDateExact,
  formatTaskDateShort,
  formatTaskDate,
  formatTaskTimeRelative,
} from '../taskView';
import { useTaskClockNow } from '../taskClock';

interface TaskDateMetaProps {
  task: Pick<ProjectTask, 'createdAt' | 'updatedAt'>;
  variant: 'compact' | 'full';
}

/**
 * Компактные даты создания и изменения задачи в строке списка:
 * сегодня — относительное время, иначе `dd.mm`/`dd.mm.yy`; точная дата с секундами
 * в нативном tooltip. Некорректная/отсутствующая дата не выводится.
 */
export function TaskDateMeta({ task, variant }: TaskDateMetaProps) {
  const now = useTaskClockNow();
  const createdExact = formatTaskDateExact(task.createdAt);
  const updatedExact = formatTaskDateExact(task.updatedAt);
  if (!createdExact && !updatedExact) return null;
  const compact = variant === 'compact';
  const iconSize = compact ? 9 : 10;
  const textClass = compact ? 'text-[9px]' : 'text-[10px]';
  return (
    <>
      {createdExact && (
        <span
          data-task-created-at={task.createdAt}
          title={`Создана: ${createdExact}`}
          className={`inline-flex shrink-0 items-center gap-0.5 tabular-nums text-slate-500 ${textClass}`}
        >
          <Clock size={iconSize} className="shrink-0" aria-hidden="true" />
          <span className="whitespace-nowrap">
            {formatTaskDateShort(task.createdAt, now)}
          </span>
        </span>
      )}
      {updatedExact && (
        <span
          data-task-updated-at={task.updatedAt}
          title={`Изменена: ${updatedExact}`}
          className={`inline-flex shrink-0 items-center gap-0.5 tabular-nums text-slate-500 ${textClass}`}
        >
          <Pencil size={iconSize} className="shrink-0" aria-hidden="true" />
          <span className="whitespace-nowrap">
            {formatTaskDateShort(task.updatedAt, now)}
          </span>
        </span>
      )}
    </>
  );
}

interface TaskDateTextProps {
  iso: string | null | undefined;
  label: 'Создана' | 'Изменена';
  icon?: ReactNode;
}

/** Дата для шапки карточки: сегодня — относительное время, иначе полная дата без секунд. */
export function TaskDateText({ iso, label, icon = null }: TaskDateTextProps) {
  const now = useTaskClockNow();
  const exact = formatTaskDateExact(iso);
  if (!exact) return null;
  const display = formatTaskTimeRelative(iso, now) || formatTaskDate(iso ?? '');
  return (
    <span className="inline-flex items-center gap-1" title={`${label}: ${exact}`}>
      {icon}
      {label}: {display}
    </span>
  );
}
