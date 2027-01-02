import { useSecondClockNow } from '@/shared/clock';

/**
 * Общие часы для относительных дат задач: один таймер на всех подписчиков
 * (обновление раз в секунду, только пока вкладка видима). Компоненты дат
 * подписываются через `useTaskClockNow`, поэтому тикают только они, а не всё дерево.
 */
export function useTaskClockNow(): number {
  return useSecondClockNow();
}
