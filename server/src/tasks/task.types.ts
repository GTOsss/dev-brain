import type {
  TaskCreateInput,
  TaskStatus,
  TaskType,
  TaskUpdateInput,
} from './task-frontmatter';

export type { TaskCreateInput, TaskStatus, TaskType, TaskUpdateInput };

export type TaskSource = 'local' | (string & {});

/** AI-сессия, которая прямо сейчас выполняет задачу (эффективный статус `in-progress`). */
export interface TaskExecutionSession {
  id: string;
  title: string;
}

/**
 * Признак «выполнено в worktree»: в файле задачи активной (не вмерженной и не
 * потерянной) ветки AI-сессии стоит `status: done`, а в основной папке задача
 * ещё не `done`. Файл в основной папке при этом не меняется.
 */
export interface TaskWorktreeDone {
  sessionId: string;
  sessionTitle: string;
  branch: string;
}

/** Унифицированная задача, независимая от хранилища (локальный `.task-manager` / внешний трекер). */
export interface ProjectTask {
  id: string;
  /** Путь от корня проекта: `.task-manager/<id>.md`. */
  path: string;
  title: string;
  /** Эффективный статус: из frontmatter, либо `in-progress`, пока задачу выполняет AI-сессия. */
  status: TaskStatus;
  /** AI-сессия, выполняющая задачу сейчас (только при статусе `in-progress`). */
  executingSession: TaskExecutionSession | null;
  /** Задача отмечена `done` в worktree активной AI-сессии (ветка ждёт мержа); иначе null. */
  worktreeDone: TaskWorktreeDone | null;
  /** Тип Conventional Commits; отсутствие в файле → `chore`. */
  type: TaskType;
  /** Scope Conventional Commits (нормализованный) или null, если не задан. */
  scope: string | null;
  /** Целая шкала 1–10, 10 — наивысший приоритет. */
  priority: number;
  /** Пути внутри `.spec/` (`<раздел>/<файл>.md` или `<раздел>`). */
  spec: string[];
  /** ISO 8601. */
  createdAt: string;
  /** ISO 8601 (mtime файла). */
  updatedAt: string;
  source: TaskSource;
  externalId: string | null;
  externalUrl: string | null;
  /** Отдельная git-ветка (worktree) AI-сессии: выполнение в `ready` или подготовка черновика в `draft`. */
  worktree: boolean;
  /** В теле файла задачи есть непустое описание (не пустой черновик, созданный из UI). */
  hasBody: boolean;
}

export interface TaskProvider {
  readonly id: string;
  readonly source: TaskSource;
  list(projectPath: string): Promise<ProjectTask[]>;
  create(projectPath: string, input: TaskCreateInput): Promise<ProjectTask>;
  update(
    projectPath: string,
    taskId: string,
    task: ProjectTask,
    changes: TaskUpdateInput,
  ): Promise<ProjectTask>;
  remove(projectPath: string, task: ProjectTask): Promise<void>;
}

export interface ProjectTasksResponse {
  tasks: ProjectTask[];
}
