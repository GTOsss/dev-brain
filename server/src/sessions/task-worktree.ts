import type { ProjectTask } from '../tasks/task.types';
import type { SessionWorktree } from '../worktrees/worktree.types';

/**
 * Задача может получить пред-созданный worktree до отправки (и при запуске
 * `onSend`), если у неё включён флаг «Отдельная ветка» и она не выполняется
 * прямо сейчас другой сессией. `ready` — выполнение, `draft`/`done` —
 * подготовительная работа в той же ветке.
 */
export function isTaskEligibleForTaskWorktree(task: ProjectTask): boolean {
  if (!task.worktree) return false;
  if (task.status === 'in-progress') return false;
  return task.status === 'draft' || task.status === 'ready' || task.status === 'done';
}

/**
 * `onSend` автоматически создаёт worktree по задаче только если его ещё нет
 * и пользователь не отказался от автоветки тумблером до отправки.
 */
export function shouldAutoCreateWorktreeOnSend(input: {
  worktree: SessionWorktree | null | undefined;
  worktreeDisabled?: boolean | null;
}): boolean {
  return !input.worktree && !input.worktreeDisabled;
}
