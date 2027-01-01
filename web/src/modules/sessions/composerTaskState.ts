import type { ProjectTask, SessionWorktree, TaskStatus } from '../../shared/types';

/** Id задачи (`t-...`) из пути `.task-manager/.../<id>.md` чипа черновика. */
export function taskIdFromRelativePath(relativePath: string): string | null {
  const segments = relativePath.split('/').filter(Boolean);
  const fileName = segments[segments.length - 1] ?? relativePath;
  const id = fileName.replace(/\.md$/i, '').trim();
  return id || null;
}

/** Уникальные id задач из путей чипов черновика в порядке следования. */
export function extractComposerTaskIds(taskPaths: string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const relativePath of taskPaths) {
    const id = taskIdFromRelativePath(relativePath);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

/** Задачи черновика, реально найденные в сторе, в порядке чипов (без дублей). */
export function resolveDraftTasks(
  tasks: ProjectTask[],
  taskPaths: string[],
): ProjectTask[] {
  const byId = new Map(tasks.map((task) => [task.id, task] as const));
  const result: ProjectTask[] = [];
  for (const id of extractComposerTaskIds(taskPaths)) {
    const task = byId.get(id);
    if (task) result.push(task);
  }
  return result;
}

/** Worktree-задачи черновика (`worktree: true`) в порядке чипов. */
export function getDraftWorktreeTasks(
  tasks: ProjectTask[],
  taskPaths: string[],
): ProjectTask[] {
  return resolveDraftTasks(tasks, taskPaths).filter((task) => task.worktree === true);
}

export type ComposerTaskWarningKind =
  | 'preparation'
  | 'in-progress'
  | 'worktree-done'
  | 'missing';

export interface ComposerTaskWarning {
  kind: ComposerTaskWarningKind;
  /** Статус задачи (или `missing`, если задача не найдена). */
  status: TaskStatus | 'missing';
  taskId: string;
  title: string | null;
  executingSessionId?: string | null;
  executingSessionTitle?: string | null;
  /** Сессия/ветка, в worktree которой задача уже отмечена `done`. */
  worktreeDoneSessionId?: string | null;
  worktreeDoneSessionTitle?: string | null;
  worktreeDoneBranch?: string | null;
  message: string;
}

/**
 * Предварительные предупреждения по задачам в черновике до отправки.
 * Смысл совпадает с серверным гейтом `onSend`: `draft`/`done` — подготовка,
 * `in-progress` другой сессией — запуск будет заблокирован, отсутствующая
 * задача — недоступна. `ready` предупреждений не даёт.
 */
export function buildComposerTaskWarnings(
  tasks: ProjectTask[],
  taskPaths: string[],
  activeSessionId: string | null,
  options?: { tasksLoading?: boolean; roMode?: boolean },
): ComposerTaskWarning[] {
  // В RO-сессии задачи/спеки — только контекст обычного чата, предупреждений о
  // подготовке/блокировке/автоветке нет.
  if (options?.roMode) return [];
  const byId = new Map(tasks.map((task) => [task.id, task] as const));
  const warnings: ComposerTaskWarning[] = [];
  for (const taskId of extractComposerTaskIds(taskPaths)) {
    const task = byId.get(taskId);
    if (!task) {
      if (options?.tasksLoading) continue;
      warnings.push({
        kind: 'missing',
        status: 'missing',
        taskId,
        title: null,
        message: `Задача ${taskId} недоступна: файл задачи не найден или удалён.`,
      });
      continue;
    }
    const worktreeDone =
      task.status !== 'done' && task.status !== 'in-progress' ? task.worktreeDone : null;
    if (worktreeDone) {
      const sessionTitle = worktreeDone.sessionTitle || worktreeDone.sessionId;
      warnings.push({
        kind: 'worktree-done',
        status: task.status,
        taskId: task.id,
        title: task.title || null,
        worktreeDoneSessionId: worktreeDone.sessionId,
        worktreeDoneSessionTitle: sessionTitle,
        worktreeDoneBranch: worktreeDone.branch,
        message: `Задача «${task.title || task.id}» (${task.id}) уже выполнена в отдельной ветке ${worktreeDone.branch}: AI-сессия «${sessionTitle}» (${worktreeDone.sessionId}). Ветка ещё не вмержена — выполнять задачу заново не нужно.`,
      });
      continue;
    }
    if (task.status === 'ready') continue;
    if (task.status === 'in-progress') {
      const executorId = task.executingSession?.id ?? null;
      if (executorId && activeSessionId && executorId === activeSessionId) continue;
      const executorTitle = task.executingSession?.title ?? null;
      const who = task.executingSession
        ? `AI-сессия «${executorTitle || executorId}» (${executorId})`
        : 'другая AI-сессия';
      warnings.push({
        kind: 'in-progress',
        status: 'in-progress',
        taskId: task.id,
        title: task.title || null,
        executingSessionId: executorId,
        executingSessionTitle: executorTitle,
        message: `Задача «${task.title || task.id}» (${task.id}) уже выполняется: ${who}. Запуск будет заблокирован.`,
      });
      continue;
    }
    warnings.push({
      kind: 'preparation',
      status: task.status,
      taskId: task.id,
      title: task.title || null,
      message: `Задача «${task.title || task.id}» (${task.id}) в статусе «${task.status}»: не готова к выполнению, будет осуществляться подготовительная работа.`,
    });
  }
  return warnings;
}

export interface AutoDraftWorktreeInput {
  sessionId: string;
  worktree: SessionWorktree | null | undefined;
  worktreeDisabled: boolean;
  sessionStarted: boolean;
  busy: boolean;
  draftTaskIds: string[];
  draftWorktreeTasks: ProjectTask[];
  attemptedKeys: Set<string>;
  roMode?: boolean;
}

export type AutoDraftWorktreePlan =
  | { type: 'create'; taskId: string; key: string; disableAuto?: undefined }
  | { type: 'cancel'; key: string; disableAuto: false }
  | { type: 'clear-disable'; key: string; disableAuto: false }
  | null;

/**
 * Решение по автоматическому пред-созданию/отмене worktree из черновика.
 * Создаётся только один worktree на сессию — для первой добавленной
 * worktree-задачи; после ошибки повторно не пытается (ключ в `attemptedKeys`);
 * удаление последнего worktree-чипа до отправки отменяет пред-созданную
 * ветку; явный отказ (`worktreeDisabled`) блокирует автосоздание.
 */
export function planAutoDraftWorktree(input: AutoDraftWorktreeInput): AutoDraftWorktreePlan {
  // RO-сессия — обычный чат только чтения: автопред-создание/отмена worktree по
  // задачам черновика не выполняются.
  if (input.roMode) return null;
  if (input.busy || input.sessionStarted) return null;
  const worktree = input.worktree ?? null;
  const active = Boolean(worktree && !worktree.mergedAt && !worktree.missingAt);
  if (active && worktree) {
    if (worktree.taskId && input.draftWorktreeTasks.length === 0) {
      const key = `${input.sessionId}:cancel:${worktree.branch}`;
      if (input.attemptedKeys.has(key)) return null;
      return { type: 'cancel', key, disableAuto: false };
    }
    return null;
  }
  if (worktree) return null; // merged / missing — новый worktree в сессии не создаётся
  if (input.worktreeDisabled) {
    if (input.draftWorktreeTasks.length === 0) {
      const key = `${input.sessionId}:clear-disable`;
      if (input.attemptedKeys.has(key)) return null;
      return { type: 'clear-disable', key, disableAuto: false };
    }
    return null;
  }
  const autoTask =
    input.draftWorktreeTasks.find((task) => task.status !== 'in-progress') ?? null;
  if (!autoTask) return null;
  const key = `${input.sessionId}:${autoTask.id}`;
  if (input.attemptedKeys.has(key)) return null;
  return { type: 'create', taskId: autoTask.id, key };
}

export interface WorktreeToggleInput {
  worktree: SessionWorktree | null | undefined;
  sessionStarted?: boolean;
  busy?: boolean;
  canEnable?: boolean;
  worktreeDisabled?: boolean;
}

export interface WorktreeToggleState {
  /** Значение `data-session-worktree-toggle`. */
  state: 'off' | 'active' | 'merged' | 'missing';
  /** `aria-checked` (включённый фиолетовый тумблер). */
  active: boolean;
  clickable: boolean;
  action: 'enable' | 'disable' | null;
  title: string;
}

/**
 * Состояние тумблера «Ветка» с учётом пред-созданного worktree и того, что
 * сессия ещё не запускалась: до первого сообщения включённую ветку можно
 * принудительно выключить, после — поведение прежнее (активная заблокирована).
 */
export function resolveWorktreeToggle(input: WorktreeToggleInput): WorktreeToggleState {
  const worktree = input.worktree ?? null;
  const busy = input.busy === true;
  const sessionStarted = input.sessionStarted === true;
  const active = Boolean(worktree && !worktree.mergedAt && !worktree.missingAt);

  if (active && worktree) {
    const source = worktree.taskId
      ? `Отдельная ветка включена задачей ${worktree.taskId} (флаг «Отдельная ветка»): ветка ${worktree.branch} ещё не вмержена.`
      : `Отдельная ветка включена вручную: ветка ${worktree.branch} ещё не вмержена.`;
    const action: 'disable' | null =
      !sessionStarted && !busy ? 'disable' : null;
    const title = busy
      ? 'Отключаем отдельную ветку (worktree)…'
      : sessionStarted
        ? `${source} Вмерживание — кнопкой в тулбаре.`
        : `${source} Нажмите, чтобы отключить отдельную ветку до отправки первого сообщения — сессия запустится в основной папке.`;
    return {
      state: 'active',
      active: true,
      clickable: action !== null,
      action,
      title,
    };
  }

  if (worktree?.mergedAt) {
    return {
      state: 'merged',
      active: false,
      clickable: false,
      action: null,
      title: `Отдельная ветка ${worktree.branch} уже вмержена. В одной сессии создаётся только один worktree — для новой ветки создайте новую сессию.`,
    };
  }

  if (worktree) {
    return {
      state: 'missing',
      active: false,
      clickable: false,
      action: null,
      title: `Ветка ${worktree.branch} потеряна. В одной сессии создаётся только один worktree — для новой ветки создайте новую сессию.`,
    };
  }

  const action =
    input.canEnable !== false && !busy ? ('enable' as const) : null;
  const title = busy
    ? 'Создаём отдельную ветку (worktree)…'
    : input.worktreeDisabled && !sessionStarted
      ? 'Отдельная ветка выключена вручную: автоматическая ветка для задачи отключена. Нажмите, чтобы создать ветку снова.'
      : 'Включить отдельную ветку (worktree): сессия будет выполняться в отдельной git-ветке от текущей ветки проекта. После работы ветку нужно вмержить обратно кнопкой в тулбаре.';
  return {
    state: 'off',
    active: false,
    clickable: action !== null,
    action,
    title,
  };
}
