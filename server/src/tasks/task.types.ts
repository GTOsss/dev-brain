import type {
  TaskCreateInput,
  TaskStatus,
  TaskType,
  TaskUpdateInput,
} from './task-frontmatter';

export type { TaskCreateInput, TaskStatus, TaskType, TaskUpdateInput };

export type TaskSource = 'local' | (string & {});

/** Унифицированная задача, независимая от хранилища (локальный `.task-manager` / внешний трекер). */
export interface ProjectTask {
  id: string;
  /** Путь от корня проекта: `.task-manager/<id>.md`. */
  path: string;
  title: string;
  status: TaskStatus;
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
  /** В теле файла задачи есть непустое описание (не черновик после Shift+Insert). */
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
