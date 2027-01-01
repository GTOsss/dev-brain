import type { ProjectTask } from '@/shared/types';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { useTasksStore } from './store';

/** Открывает карточку задачи из любого места UI (например, из списка AI-сессий). */
export function openTaskById(taskId: string): void {
  if (!taskId) return;
  useWorkspaceStore.getState().setPanel('tasks');
  void useTasksStore.getState().selectTask(taskId);
}

/** Задача, которую прямо сейчас выполняет указанная AI-сессия (если есть). */
export function findExecutingTaskForSession(
  tasks: ProjectTask[],
  sessionId: string,
): ProjectTask | null {
  if (!sessionId) return null;
  return (
    tasks.find(
      (task) => task.status === 'in-progress' && task.executingSession?.id === sessionId,
    ) ?? null
  );
}

/**
 * Задача, отмеченная `done` в worktree указанной AI-сессии (ветка ещё не
 * вмержена, активного прогона нет) — признак «Готово в ветке».
 */
export function findWorktreeDoneTaskForSession(
  tasks: ProjectTask[],
  sessionId: string,
): ProjectTask | null {
  if (!sessionId) return null;
  return (
    tasks.find(
      (task) =>
        task.status !== 'done' &&
        task.status !== 'in-progress' &&
        task.worktreeDone?.sessionId === sessionId,
    ) ?? null
  );
}
