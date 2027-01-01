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
  /**
   * Служебный коммит-снимок рабочей копии на момент старта (если в основной
   * папке были незакоммиченные/неотслеживаемые изменения). Ветка worktree
   * стартует от него, а мерж применяет только дельту `baseSnapshot..branch`.
   */
  baseSnapshot?: string | null;
  /** Хеш squash-коммита, созданного при вмерживании (для diff после мержа). */
  mergedCommit?: string | null;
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
  | 'CONFLICT_STALE'
  | 'CONFLICT_NOT_RESOLVED'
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
  projectId?: string | null;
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
  /** Режим job'а: обычный squash-мерж или завершение разрешения конфликта. */
  mode?: 'merge' | 'complete' | null;
  /** Id активного разрешения конфликта (для complete и для очистки после мержа). */
  conflictId?: string | null;
  /** Снимок рабочей копии основной папки на старте worktree (база мержа/конфликтов). */
  baseSnapshot?: string | null;
  /** Итоговое дерево рабочей копии (W') для восстановления после update-ref. */
  workingTree?: string | null;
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
  /** Активное разрешение конфликта (если есть) для восстановления экрана в UI. */
  hasConflict?: boolean;
  conflictId?: string | null;
  conflict?: WorktreeConflictSummary | null;
}

export interface WorktreePreviewCommit {
  hash: string;
  shortHash: string;
  authorName: string;
  authorDate: string;
  subject: string;
}

export interface WorktreePreviewFileEntry {
  path: string;
  oldPath?: string;
  status: 'modified' | 'added' | 'untracked' | 'deleted' | 'conflict' | 'renamed';
}

export interface WorktreeMergePreview {
  branch: string;
  baseBranch: string | null;
  currentHead: string | null;
  baseSnapshot: string | null;
  hasChanges: boolean;
  hasConflicts: boolean;
  conflicts: string[];
  branchConflicts: string[];
  workingCopyConflicts: string[];
  commitMessage: string;
  squashFiles: WorktreePreviewFileEntry[];
  recentCommits: WorktreePreviewCommit[];
  existingConflictId: string | null;
}

export interface WorktreeDiffSummary {
  available: boolean;
  branch: string;
  baseBranch: string | null;
  base: string | null;
  target: string | null;
  merged: boolean;
  mergedCommit: string | null;
  files: WorktreePreviewFileEntry[];
}

export interface WorktreeDiffContents {
  path: string;
  oldPath?: string;
  status: WorktreePreviewFileEntry['status'];
  binary: boolean;
  truncated: boolean;
  oldContent: string;
  newContent: string;
  notice: string | null;
}

export type WorktreeConflictType =
  | 'content'
  | 'add/add'
  | 'modify/delete'
  | 'delete/modify'
  | 'binary';

export type WorktreeConflictFileStatus = 'unresolved' | 'resolved';

export type WorktreeConflictSide = 'ours' | 'theirs';

export interface WorktreeConflictBlock {
  id: string;
  index: number;
  /** Смещения символов в результате (включая строки маркеров конфликта). */
  start: number;
  end: number;
  /** 1-based номера строк в результате. */
  startLine: number;
  endLine: number;
  /** Вариант из текущей (основной) ветки — левая панель. */
  ours: string;
  /** Вариант из вливаемой ветки worktree — правая панель. */
  theirs: string;
  /** Общий предок (если доступен). */
  base?: string;
  /** Алиасы для UI/клиентов. */
  left?: string;
  right?: string;
  our?: string;
  their?: string;
}

export interface WorktreeConflictFileSummary {
  path: string;
  conflictType: WorktreeConflictType;
  /** Файл без конфликтов, автоматически включённый в результат слияния. */
  autoMerged: boolean;
  status: WorktreeConflictFileStatus;
  binary: boolean;
  oursDeleted: boolean;
  theirsDeleted: boolean;
  baseDeleted?: boolean;
  /** Сколько конфликтных блоков осталось (для бинарных/удалённых — 1/0). */
  conflictCount: number;
  totalConflicts?: number;
  remainingConflicts?: number;
  truncated: boolean;
  hasDraft?: boolean;
  draftSavedAt?: string | null;
  draftDeleted?: boolean | null;
  resolvedChoice?: WorktreeConflictSide | 'delete' | null;
}

export interface WorktreeConflictFileDetails extends WorktreeConflictFileSummary {
  base: string | null;
  ours: string | null;
  theirs: string | null;
  result: string | null;
  baseExists: boolean;
  oursExists: boolean;
  theirsExists: boolean;
  resultExists: boolean;
  baseBlob?: string | null;
  oursBlob?: string | null;
  theirsBlob?: string | null;
  baseMode?: string | null;
  oursMode?: string | null;
  theirsMode?: string | null;
  blocks: WorktreeConflictBlock[];
  /** Полные тексты результата без конфликтных блоков выбранной стороны. */
  nonConflicting?: {
    ours: string | null;
    theirs: string | null;
  };
  maxBytes?: number;
}

export interface WorktreeConflictStoredFile extends WorktreeConflictFileDetails {
  /** Черновик результата, сохранённый пользователем (null — ещё не сохраняли). */
  draftContent?: string | null;
}

export interface WorktreeConflictState {
  conflictId: string;
  sessionId: string;
  projectId: string | null;
  projectPath: string;
  branch: string;
  baseBranch: string;
  expectedHead: string;
  branchHead: string;
  mergeBase: string | null;
  worktreePath?: string | null;
  commitMessage: string;
  createdAt: string;
  updatedAt: string;
  files: WorktreeConflictStoredFile[];
  /** Для новых снимков: конфликт ветки с основной веткой или с рабочей копией. */
  kind?: 'branch' | 'working-copy' | null;
  /** Для working-copy: коммит результата слияния ветки поверх основной ветки. */
  targetCommit?: string | null;
  /** Для working-copy: снимок рабочей копии (коммит-потомок expectedHead). */
  workingCopySnapshot?: string | null;
}

export interface WorktreeConflictSummary {
  conflictId: string;
  sessionId: string;
  projectId: string | null;
  branch: string;
  baseBranch: string;
  expectedHead: string;
  branchHead: string;
  createdAt: string;
  updatedAt: string;
  files: WorktreeConflictFileSummary[];
  /** Сколько конфликтных блоков ещё не разрешено (суммарно). */
  conflictCount: number;
  totalConflicts: number;
  totalFiles: number;
  resolvedFiles: number;
  unresolvedFiles: number;
}

export interface WorktreeConflictFileSaveInput {
  path: string;
  content?: string;
  deleted?: boolean;
  resolved?: boolean;
  choice?: WorktreeConflictSide | 'delete';
  side?: WorktreeConflictSide | 'delete';
  take?: WorktreeConflictSide | 'delete';
}

/** Реальное состояние worktree/ветки в git, полученное сверкой. */
export interface WorktreeInspection {
  branchExists: boolean;
  worktreeExists: boolean;
  /** Ветка существует и её коммиты уже содержатся в `baseBranch`. */
  mergedIntoBase: boolean;
}

/** Статус batch-мержа worktree-сессий проекта. */
export type WorktreeMergeBatchStatus = 'running' | 'blocked' | 'completed' | 'failed';

/** Статус сессии внутри batch-мержа. */
export type WorktreeMergeBatchEntryStatus = 'pending' | 'merged' | 'skipped' | 'blocked';

export interface WorktreeMergeBatchEntry {
  sessionId: string;
  title: string;
  branch: string | null;
  baseBranch: string | null;
  taskId: string | null;
  status: WorktreeMergeBatchEntryStatus;
  /** Код причины для skipped/blocked (например `ACTIVE_RUN`, `CONFLICT`, `NOT_FOUND`). */
  code?: string | null;
  /** Человекочитаемая причина для skipped/blocked. */
  message?: string | null;
  conflictId?: string | null;
  conflicts?: string[];
  /** Итог успешного мержа. */
  commitHash?: string | null;
  committedChanges?: boolean;
  alreadyMerged?: boolean;
  jobId?: string | null;
  updatedAt?: string | null;
}

/** Сессия, заблокировавшая batch из-за merge-конфликта. */
export interface WorktreeMergeBatchBlocked {
  sessionId: string;
  conflictId: string | null;
  conflicts: string[];
  details?: unknown;
}

/** Сохраняемый batch-файл `<DATA_DIR>/merge-batches/<projectKey>/<batchId>.json`. */
export interface WorktreeMergeBatch {
  batchId: string;
  ownerId: string;
  projectId: string;
  projectPath: string;
  createdAt: string;
  updatedAt: string;
  status: WorktreeMergeBatchStatus;
  failFast: boolean;
  entries: WorktreeMergeBatchEntry[];
  blocked: WorktreeMergeBatchBlocked | null;
}

/** Элемент списка активных worktree-сессий, ожидающих мержа. */
export interface WorktreePendingMergeItem {
  sessionId: string;
  title: string;
  branch: string;
  baseBranch: string | null;
  taskId: string | null;
  createdAt: string;
  /** Предварительная оценка изменений ветки (null — не удалось посчитать). */
  hasChanges: boolean | null;
  /** Предварительная оценка конфликтов (null — не удалось посчитать). */
  hasConflicts: boolean | null;
  conflicts: string[];
  branchConflicts?: string[];
  workingCopyConflicts?: string[];
  existingConflictId?: string | null;
  previewError?: string | null;
}

export interface WorktreeMergeAllMerged {
  sessionId: string;
  title: string;
  branch: string | null;
  commitHash: string | null;
  committedChanges: boolean;
  alreadyMerged: boolean;
  jobId?: string | null;
}

export interface WorktreeMergeAllSkipped {
  sessionId: string;
  title: string;
  branch: string | null;
  code: string;
  message: string;
}

/** Изменение сессии для рассылки `session:updated` после batch-мержа. */
export interface WorktreeMergeSessionChange {
  sessionId: string;
  worktree: SessionWorktree | null;
}

/** Итог batch-мержа (ответ `POST /api/worktrees/merge-all` и продолжения batch). */
export interface WorktreeMergeAllResult {
  batchId: string;
  projectId: string;
  status: 'completed' | 'blocked' | 'failed';
  merged: WorktreeMergeAllMerged[];
  skipped: WorktreeMergeAllSkipped[];
  /** Заблокировавшая сессия и её конфликт (если есть). */
  conflict: (WorktreeMergeBatchBlocked & { code?: string; message?: string | null }) | null;
  blocked?: WorktreeMergeBatchBlocked | null;
  /** Удобное для CLI/harness поле — conflictId заблокировавшей сессии. */
  conflictId?: string | null;
  remaining: number;
  sessions: WorktreeMergeBatchEntry[];
  changed?: WorktreeMergeSessionChange[];
}

/** Вход batch-мержа (`POST /api/worktrees/merge-all`). */
export interface WorktreeMergeAllInput {
  projectId?: string;
  sessionIds?: string[];
  all?: boolean;
  cwd?: string;
  failFast?: boolean;
  batchId?: string;
  resume?: boolean;
}
