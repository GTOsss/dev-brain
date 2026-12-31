import type { TaskType } from '../tasks/task-frontmatter';

/**
 * Сессионный git-worktree: отдельная ветка сессии, созданная по флагу задачи
 * `worktree: true`, и её рабочий каталог вне основного проекта.
 */
export interface SessionWorktree {
  /** Имя отдельной ветки, например `dev-brain/kommit-merge-t-20261230-172256`. */
  branch: string;
  /** Рабочий каталог проекта внутри worktree (null после вмерживания/очистки). */
  path: string | null;
  /** Основная ветка, от которой создан worktree и в которую он вмерживается. */
  baseBranch: string | null;
  /** Коммит основной ветки на момент создания worktree (для определения мержа без гонок). */
  baseCommit?: string | null;
  /** Задача, чей флаг `worktree` включил режим отдельной ветки (null — включён вручную). */
  taskId: string | null;
  /** Снимок метаданных задачи/сессии на момент создания worktree (для коммита мержа). */
  taskTitle?: string | null;
  taskType?: TaskType | null;
  taskScope?: string | null;
  /** Очищенный заголовок сессии на момент создания worktree. */
  sessionTitle?: string | null;
  createdAt: string;
  /** ISO-время успешного вмерживания ветки обратно в основную ветку. */
  mergedAt: string | null;
  /** ISO-время, когда сверка обнаружила пропажу ветки/worktree без признака мержа. */
  missingAt?: string | null;
}

export interface WorktreeCreateInput {
  sessionId: string;
  projectId: string;
  projectPath: string;
  taskId: string | null;
  taskTitle?: string | null;
  taskType?: TaskType | string | null;
  taskScope?: string | null;
  /** Заголовок сессии (очищается от токенов-чипов перед сохранением). */
  sessionTitle?: string | null;
  /** Текст первого сообщения без очистки — fallback для taskTitle ручного worktree. */
  originText?: string | null;
  /** Имя проекта — scope по умолчанию для ручного worktree. */
  projectName?: string | null;
}

export interface WorktreeMergeInput {
  /** Путь основного проекта (не worktree). */
  projectPath: string;
  worktree: SessionWorktree;
  /** Сообщение авто-коммита незакоммиченных изменений worktree перед merge. */
  commitMessage: string;
}

export interface WorktreeMergeResult {
  merged: true;
  branch: string;
  /** HEAD основной ветки после merge (null, если коммит определить не удалось). */
  commitHash: string | null;
  /** Был ли создан авто-коммит изменений worktree перед merge. */
  committedChanges: boolean;
  /** Ветка уже была вмержена в основную до вызова (мерж не потребовался). */
  alreadyMerged: boolean;
  /** Идентификатор merge-job (для API/CLI). */
  jobId?: string | null;
}

export type WorktreeMergeErrorCode =
  | 'ACTIVE_RUN'
  | 'BRANCH_NOT_FOUND'
  | 'BRANCH_MISMATCH'
  | 'BOARD_DIRTY_CONFLICT'
  | 'CONFLICT'
  | 'GIT_ERROR'
  | 'MERGE_IN_PROGRESS'
  | 'INTERRUPTED'
  | 'NOT_FOUND';

export interface WorktreeMergeErrorBody {
  code: WorktreeMergeErrorCode;
  message: string;
  details?: unknown;
  stage?: string;
  recoverable: boolean;
  jobId?: string | null;
}

export type WorktreeMergeJobStage =
  | 'prepared'
  | 'squashed'
  | 'committed'
  | 'stash_restored'
  | 'done'
  | 'failed';

export interface WorktreeMergeJobStep {
  stage: WorktreeMergeJobStage;
  at: string;
  detail?: string;
  durationMs?: number;
  stderr?: string;
}

export interface WorktreeMergeJob {
  jobId: string;
  sessionId: string;
  projectPath: string;
  branch: string;
  baseBranch: string | null;
  commitMessage: string;
  worktreePath: string | null;
  expectedHead: string | null;
  newCommit: string | null;
  stashRef: string | null;
  stashMessage: string | null;
  committedChanges: boolean;
  fallback: 'merge-squash' | null;
  stage: WorktreeMergeJobStage;
  createdAt: string;
  updatedAt: string;
  workerPid: number | null;
  steps: WorktreeMergeJobStep[];
  result: WorktreeMergeResult | null;
  error: WorktreeMergeErrorBody | null;
}

export interface MergeProjectLock {
  jobId: string;
  sessionId: string;
  projectPath: string;
  pid: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorktreeMergeStatus {
  jobId: string | null;
  sessionId: string;
  status: 'idle' | 'pending' | 'done' | 'failed';
  active: boolean;
  stage: WorktreeMergeJobStage | null;
  branch: string | null;
  result: WorktreeMergeResult | null;
  error: WorktreeMergeErrorBody | null;
  recoverable: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

/** Реальное состояние worktree/ветки в git, полученное сверкой. */
export interface WorktreeInspection {
  branchExists: boolean;
  worktreeExists: boolean;
  /** Ветка существует и её коммиты уже содержатся в `baseBranch`. */
  mergedIntoBase: boolean;
}
