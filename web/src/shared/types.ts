export type UserRole = 'admin' | 'user';

export interface User {
  id: string;
  username: string;
  displayName: string | null;
  role: UserRole;
  harnessEnabled?: boolean;
  harnessPresetId?: string | null;
  createdAt?: string;
}

export interface HarnessPreset {
  id: string;
  name: string;
  description?: string;
  model: string;
}

export interface HarnessPresetsResponse {
  defaultPresetId: string;
  presets: HarnessPreset[];
}

export interface Project {
  id: string;
  name: string;
  path: string;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectEntry {
  name: string;
  path: string;
  type: 'directory' | 'file';
}

export interface ProjectDirectoryListing {
  path: string;
  entries: ProjectEntry[];
}

export interface ProjectSpecFile {
  name: string;
  path: string;
  relativePath: string;
  title: string;
  description: string;
}

export interface ProjectSpecSection {
  name: string;
  path: string;
  files: ProjectSpecFile[];
}

export interface ProjectSpecTree {
  sections: ProjectSpecSection[];
}

export interface ProjectFileContent {
  path: string;
  name: string;
  size: number;
  content: string | null;
  binary: boolean;
  truncated: boolean;
  mtimeMs: number;
}

export type TaskStatus = 'draft' | 'ready' | 'in-progress' | 'done';

export const TASK_STATUSES: readonly TaskStatus[] = [
  'draft',
  'ready',
  'in-progress',
  'done',
];

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  draft: 'draft',
  ready: 'ready',
  'in-progress': 'in-progress',
  done: 'done',
};

export const TASK_STATUS_SHORT_LABELS: Record<TaskStatus, string> = {
  draft: 'draft',
  ready: 'ready',
  'in-progress': 'in-progress',
  done: 'done',
};

export function taskStatusLabel(status: TaskStatus): string {
  return TASK_STATUS_LABELS[status] ?? status;
}

export type TaskSource = 'local' | (string & {});

export type TaskType =
  | 'feat'
  | 'fix'
  | 'docs'
  | 'chore'
  | 'refactor'
  | 'perf'
  | 'test'
  | 'style'
  | 'build'
  | 'ci'
  | 'revert';

export const TASK_TYPES: readonly TaskType[] = [
  'feat',
  'fix',
  'docs',
  'chore',
  'refactor',
  'perf',
  'test',
  'style',
  'build',
  'ci',
  'revert',
];

/** AI-сессия, которая выполняет задачу (эффективный статус `in-progress`). */
export interface TaskExecutionSession {
  id: string;
  title: string;
}

/** Задача отмечена `done` в worktree активной AI-сессии (ветка ждёт вмерживания). */
export interface TaskWorktreeDone {
  sessionId: string;
  sessionTitle: string;
  branch: string;
}

export interface ProjectTask {
  id: string;
  /** Путь от корня проекта: `.task-manager/<id>.md`. */
  path: string;
  title: string;
  /** Эффективный статус: из `status` frontmatter, либо `in-progress`, пока задачу выполняет AI-сессия. */
  status: TaskStatus;
  /** AI-сессия, выполняющая задачу сейчас (только при статусе `in-progress`). */
  executingSession?: TaskExecutionSession | null;
  /** Задача отмечена `done` в worktree активной AI-сессии (ветка ждёт мержа); иначе null. */
  worktreeDone?: TaskWorktreeDone | null;
  /** Тип Conventional Commits; отсутствие в файле → `chore`. */
  type: TaskType;
  /** Scope Conventional Commits (нормализованный) или null. */
  scope: string | null;
  /** Числовая шкала 1–10, 10 — наивысший приоритет. */
  priority: number;
  /** Пути внутри `.spec/` (`<раздел>/<файл>.md` или `<раздел>`). */
  spec: string[];
  createdAt: string;
  updatedAt: string;
  source: TaskSource;
  externalId: string | null;
  externalUrl: string | null;
  /** Отдельная git-ветка (worktree) AI-сессии: выполнение в `ready` или подготовка черновика в `draft`. */
  worktree: boolean;
  /** В теле файла есть непустое описание. */
  hasBody: boolean;
}

export interface ProjectTasksResponse {
  tasks: ProjectTask[];
}

export type GitFileStatus =
  | 'modified'
  | 'added'
  | 'untracked'
  | 'deleted'
  | 'ignored'
  | 'conflict'
  | 'renamed';

export interface ProjectGitStatusEntry {
  path: string;
  oldPath?: string;
  status: GitFileStatus;
}

export interface ProjectGitStatus {
  isGitRepository: boolean;
  entries: ProjectGitStatusEntry[];
}

export interface ProjectGitChangeEntry extends ProjectGitStatusEntry {
  oldPath?: string;
  indexStatus: string;
  worktreeStatus: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
}

export interface ProjectGitCommitStatus {
  isGitRepository: boolean;
  branch: string | null;
  detached: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  entries: ProjectGitChangeEntry[];
  lastCommitMessage: string | null;
  recentMessages: string[];
}

export interface GitDiffLine {
  type: 'context' | 'add' | 'del';
  content: string;
  oldLine: number | null;
  newLine: number | null;
}

export interface GitDiffHunk {
  header: string;
  oldStart: number;
  newStart: number;
  lines: GitDiffLine[];
}

export interface ProjectGitFileDiff {
  path: string;
  oldPath?: string;
  status: GitFileStatus;
  binary: boolean;
  truncated: boolean;
  additions: number;
  deletions: number;
  hunks: GitDiffHunk[];
  notice: string | null;
}

export interface ProjectGitHeadContent {
  isGitRepository: boolean;
  existsInHead: boolean;
  binary: boolean;
  content: string;
}

export interface ProjectGitHistoryCommit {
  hash: string;
  shortHash: string;
  authorName: string;
  authorEmail: string;
  authorDate: string;
  commitDate: string | null;
  subject: string;
  body: string;
  parents: string[];
  refs: string[];
  isMerge: boolean;
}

export interface ProjectGitHistory {
  isGitRepository: boolean;
  hasHead: boolean;
  branch: string | null;
  detached: boolean;
  commits: ProjectGitHistoryCommit[];
  hasMore: boolean;
  limit: number;
  skip: number;
}

export interface ProjectGitCommitFileEntry {
  path: string;
  oldPath?: string;
  status: GitFileStatus;
}

export interface ProjectGitCommitFiles {
  isGitRepository: boolean;
  hash: string;
  files: ProjectGitCommitFileEntry[];
}

export interface ProjectGitCommitDiffContents {
  path: string;
  oldPath?: string;
  status: GitFileStatus;
  binary: boolean;
  truncated: boolean;
  oldContent: string;
  newContent: string;
  notice: string | null;
}

export interface GitCommitResult {
  ok: boolean;
  hash: string;
  subject: string;
  pushed?: boolean;
  pushError?: string;
  status: ProjectGitCommitStatus;
}

export interface GitCommitMessageResult {
  message: string;
  model?: string;
}

export interface GitRollbackResult {
  ok: boolean;
  rolledBack: string[];
  status: ProjectGitCommitStatus;
}

export interface GitStageResult {
  ok: boolean;
  staged: string[];
  status: ProjectGitCommitStatus;
}

export interface SessionOrigin {
  /** Первое пользовательское сообщение (с токенами путей). */
  text: string;
  /** Уникальные токены задач `/.task-manager/...` из первого сообщения. */
  tasks: string[];
  /** Уникальные токены спецификаций `/.spec/...` из первого сообщения. */
  specs: string[];
}

export interface SessionWorktree {
  /** Имя отдельной ветки сессии. */
  branch: string;
  /** Рабочий каталог проекта внутри worktree (null после вмерживания/потери). */
  path: string | null;
  /** Основная ветка, от которой создан worktree. */
  baseBranch: string | null;
  /** Коммит основной ветки на момент создания worktree. */
  baseCommit?: string | null;
  /** Снимок рабочей копии на момент старта (если в основной папке были правки). */
  baseSnapshot?: string | null;
  /** Хеш squash-коммита, созданного при вмерживании (для diff после мержа). */
  mergedCommit?: string | null;
  /** Задача, чей флаг `worktree` включил отдельную ветку (null — вручную). */
  taskId: string | null;
  /** Снимок названия/типа/scope задачи (или ручного worktree) на момент создания. */
  taskTitle?: string | null;
  taskType?: TaskType | null;
  taskScope?: string | null;
  /** Очищенный заголовок сессии на момент создания. */
  sessionTitle?: string | null;
  createdAt: string;
  /** ISO-время успешного вмерживания ветки обратно (null — ещё не вмержена). */
  mergedAt: string | null;
  /** ISO-время, когда сверка не нашла ветку/worktree без признака мержа. */
  missingAt?: string | null;
}

export interface SessionWorktreeMergeResult {
  merged: true;
  branch: string;
  commitHash: string | null;
  committedChanges: boolean;
  /** Ветка уже была вмержена до вызова. */
  alreadyMerged: boolean;
  jobId?: string | null;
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
  status: GitFileStatus;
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
  status: GitFileStatus;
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
  start: number;
  end: number;
  startLine: number;
  endLine: number;
  ours: string;
  theirs: string;
  base?: string;
  left?: string;
  right?: string;
  our?: string;
  their?: string;
}

export interface WorktreeConflictFileSummary {
  path: string;
  conflictType: WorktreeConflictType;
  autoMerged: boolean;
  status: WorktreeConflictFileStatus;
  binary: boolean;
  oursDeleted: boolean;
  theirsDeleted: boolean;
  baseDeleted?: boolean;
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
  blocks: WorktreeConflictBlock[];
  nonConflicting?: {
    ours: string | null;
    theirs: string | null;
  };
  maxBytes?: number;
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
  conflictCount: number;
  totalConflicts: number;
  totalFiles: number;
  resolvedFiles: number;
  unresolvedFiles: number;
}

export interface WorktreeMergeStatus {
  jobId: string | null;
  sessionId: string;
  status: 'idle' | 'pending' | 'done' | 'failed';
  active: boolean;
  stage: string | null;
  branch: string | null;
  result: SessionWorktreeMergeResult | null;
  error: {
    code: string;
    message: string;
    details?: any;
    stage?: string;
    recoverable: boolean;
    jobId?: string | null;
  } | null;
  recoverable: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  hasConflict?: boolean;
  conflictId?: string | null;
  conflict?: WorktreeConflictSummary | null;
}

export interface Session {
  id: string;
  title: string;
  projectId: string;
  ownerId: string;
  harnessEnabled: boolean;
  harnessPresetId?: string | null;
  safeMode?: boolean;
  /** Режим только чтения (RO): harness только читает и ищет в проекте. */
  roMode?: boolean;
  opencodeSessionId?: string | null;
  /** Происхождение сессии: текст первого запроса и ссылки на задачи/спеки. */
  origin?: SessionOrigin | null;
  /** Сессионный git-worktree (отдельная ветка), если включён флагом задачи. */
  worktree?: SessionWorktree | null;
  /** Пользователь явно выключил автоветку для задачи в черновике (до отправки). */
  worktreeDisabled?: boolean;
  /** Сессия помечена как подготовка к работе (черновик): правит задачу/спеку, не выполняя её. */
  preparation?: boolean;
  /** Есть непрочитанный ответ harness (завершился, пока чат не был виден пользователю). */
  unread?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type ActionCommentEffect = 'read' | 'write' | 'destructive';
export type ActionCommentSensitivity = 'none' | 'personal' | 'secret';

export interface ActionCommentAssessment {
  risk: number;
  effect: ActionCommentEffect;
  sensitivity: ActionCommentSensitivity;
}

export interface MessageActionComment {
  text: string;
  kind: string;
  model?: string;
  createdAt: number;
  assessment?: ActionCommentAssessment;
}

export interface MessageAction {
  id: string;
  callId?: string;
  tool: string;
  status: string;
  title?: string;
  input?: unknown;
  output?: string;
  error?: string;
  metadata?: Record<string, unknown>;
  startedAt?: number;
  finishedAt?: number;
  comment?: MessageActionComment | null;
}

export interface SessionPermissionRequest {
  id: string;
  sessionID: string;
  action: string;
  resources: string[];
  save?: string[];
  metadata?: Record<string, unknown>;
  source?: {
    type?: string;
    messageID?: string;
    id?: string;
  };
  message?: string;
}

export interface SessionPermission {
  request: SessionPermissionRequest;
  action?: MessageAction | null;
  hint?: string;
  hintAssessment?: ActionCommentAssessment | null;
  hintLoading?: boolean;
  hintError?: string | null;
}

export interface MessageUsage {
  cost?: number;
  input?: number;
  output?: number;
  reasoning?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/** Снимок заполненности контекстного окна OpenCode-сессии. */
export interface OpencodeContextUsage {
  /** Размер контекстного окна модели в токенах (0 — неизвестен). */
  contextWindow: number;
  /** Сколько токенов занято в активном контексте. */
  usedTokens: number;
  /** Доля использованного контекста, 0..100 (null — окно неизвестно). */
  percent: number | null;
  /** Модель, для которой посчитан контекст (`provider/model`). */
  model?: string | null;
  /** Время снимка (unix ms). */
  updatedAt: number;
}

export type MessageTimelineSegment =
  | { type: 'reasoning'; content: string }
  | { type: 'text'; content: string }
  | { type: 'action'; actionId: string };

export type OpencodeFormValue = string | number | boolean | string[];

export interface MessageFormAnswerValue {
  value: string | number | boolean;
  label: string;
  description?: string;
}

export interface MessageFormAnswerItem {
  key: string;
  title?: string;
  description?: string;
  values: MessageFormAnswerValue[];
}

export interface MessageFormAnswers {
  formId: string;
  title: string;
  items: MessageFormAnswerItem[];
}

export type OpencodeFormAnswer = Record<string, OpencodeFormValue>;

export interface OpencodeFormOption {
  value: string;
  label: string;
  description?: string;
}

export interface OpencodeFormWhen {
  key: string;
  op: 'eq' | 'neq';
  value: string | number | boolean;
}

export type OpencodeFormFieldType =
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'multiselect'
  | 'external';

export interface OpencodeFormField {
  key: string;
  type: OpencodeFormFieldType;
  title?: string;
  description?: string;
  required?: boolean;
  hidden?: boolean;
  when?: OpencodeFormWhen[];
  format?: string;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  placeholder?: string;
  default?: OpencodeFormValue;
  options?: OpencodeFormOption[];
  custom?: boolean;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  url?: string;
}

export interface OpencodeForm {
  id: string;
  sessionID: string;
  title: string;
  metadata?: Record<string, unknown>;
  fields: OpencodeFormField[];
}

export type SessionAttachmentKind = 'image' | 'pdf' | 'text' | 'file';

/** Метаданные вложения сообщения AI-сессии (без содержимого файла). */
export interface SessionAttachmentMeta {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: SessionAttachmentKind;
}

/** Вложение сессии, загруженное на сервер (ответ REST-эндпоинта). */
export interface SessionAttachment extends SessionAttachmentMeta {
  sessionId: string;
}

/**
 * Метки времени прогона harness (unix ms):
 * отправка сообщения пользователем, фактический старт выполнения (промпт в OpenCode)
 * и завершение прогона. Недоступные метки — `null`.
 */
export interface SessionRunTiming {
  sentAt: number | null;
  startedAt: number | null;
  finishedAt?: number | null;
}

export interface MessageMeta {
  sessionId?: string | null;
  usage?: MessageUsage | null;
  steps?: number;
  /** Снимок заполненности контекстного окна OpenCode-сессии. */
  contextUsage?: OpencodeContextUsage | null;
  /** Метки времени прогона harness для таймера в тулбаре сессии. */
  runTiming?: SessionRunTiming | null;
  /** Ответ был остановлен пользователем через кнопку Stop. */
  interrupted?: boolean | null;
  reasoning?: string | null;
  timeline?: MessageTimelineSegment[] | null;
  files?: string[] | null;
  formAnswers?: MessageFormAnswers | null;
  error?: string | null;
  /** Ответ восстановлен из собственной сессии OpenCode после потери прогона. */
  recoveredFrom?: 'opencode' | null;
  /** Ответ harness утерян: прогон завершился без результата, восстановить не удалось. */
  lost?: boolean | null;
  /** Вложения пользовательского сообщения (файлы лежат на сервере в DATA_DIR). */
  attachments?: SessionAttachmentMeta[] | null;
}

export interface Message {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  actions?: MessageAction[] | null;
  meta?: MessageMeta | null;
  createdAt: string;
}
