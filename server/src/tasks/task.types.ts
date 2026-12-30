import type { TaskCreateInput, TaskStatus } from './task-frontmatter';

export type { TaskCreateInput, TaskStatus };

export type TaskSource = 'local' | (string & {});

/** Унифицированная задача, независимая от хранилища (локальный `.task-manager` / внешний трекер). */
export interface ProjectTask {
  id: string;
  /** Путь от корня проекта: `.task-manager/todo/<id>.md`. */
  path: string;
  title: string;
  status: TaskStatus;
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
}

export interface TaskProvider {
  readonly id: string;
  readonly source: TaskSource;
  list(projectPath: string): Promise<ProjectTask[]>;
  create(projectPath: string, input: TaskCreateInput): Promise<ProjectTask>;
  changeStatus(
    projectPath: string,
    taskId: string,
    task: ProjectTask,
    status: TaskStatus,
  ): Promise<ProjectTask>;
  remove(projectPath: string, task: ProjectTask): Promise<void>;
}

export interface ProjectTasksResponse {
  tasks: ProjectTask[];
}
