/**
 * Сессионный git-worktree: отдельная ветка сессии, созданная по флагу задачи
 * `worktree: true`, и её рабочий каталог вне основного проекта.
 */
export interface SessionWorktree {
  /** Имя отдельной ветки, например `dev-brain/t-20261230-172256-1a2b3c4d`. */
  branch: string;
  /** Рабочий каталог проекта внутри worktree (null после вмерживания/очистки). */
  path: string | null;
  /** Основная ветка, от которой создан worktree и в которую он вмерживается. */
  baseBranch: string | null;
  /** Задача, чей флаг `worktree` включил режим отдельной ветки. */
  taskId: string | null;
  createdAt: string;
  /** ISO-время успешного вмерживания ветки обратно в основную ветку. */
  mergedAt: string | null;
}

export interface WorktreeCreateInput {
  sessionId: string;
  projectId: string;
  projectPath: string;
  taskId: string | null;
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
  /** HEAD основной ветки после merge (null, если мержить было нечего). */
  commitHash: string | null;
  /** Был ли создан авто-коммит изменений worktree перед merge. */
  committedChanges: boolean;
}
