import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { promises as fs } from 'fs';
import * as path from 'path';
import {
  TASK_DIR_NAME,
  TASK_MAX_COUNT,
  TASK_MAX_FILE_BYTES,
  TASK_STATUSES,
  normalizePriority,
  normalizeSpecPaths,
  normalizeTaskScope,
  normalizeTaskType,
  parseTaskFrontmatter,
  serializeNewTaskFile,
  setTaskMetaFieldInContent,
  setTaskWorktreeInContent,
  type TaskCreateInput,
  type TaskStatus,
  type TaskUpdateInput,
} from './task-frontmatter';
import type { ProjectTask, TaskProvider } from './task.types';

const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function isSafeTaskId(taskId: string): boolean {
  return TASK_ID_RE.test(taskId) && !taskId.includes('..');
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function realRoot(projectPath: string): Promise<string> {
  try {
    return await fs.realpath(path.resolve(projectPath));
  } catch {
    throw new NotFoundException('Директория проекта недоступна');
  }
}

function formatTaskId(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `t-${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(
    now.getUTCHours(),
  )}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
}

function parseCreatedAt(value: string | undefined, fallbackMs: number): string {
  if (value) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return new Date(fallbackMs).toISOString();
}

function taskFromFile(
  status: TaskStatus,
  fileName: string,
  content: string,
  mtimeMs: number,
): ProjectTask {
  const id = fileName.replace(/\.md$/i, '');
  const parsed = parseTaskFrontmatter(content);
  const title = parsed.data.title || id;
  return {
    id,
    path: `${TASK_DIR_NAME}/${status}/${fileName}`,
    title,
    status,
    type: normalizeTaskType(parsed.data.type),
    scope: normalizeTaskScope(parsed.data.scope),
    priority: parsed.data.priority ?? 5,
    spec: parsed.data.spec,
    createdAt: parseCreatedAt(parsed.data.createdAt, mtimeMs),
    updatedAt: new Date(mtimeMs).toISOString(),
    source: parsed.data.source || 'local',
    externalId: parsed.data.externalId ?? null,
    externalUrl: parsed.data.externalUrl ?? null,
    worktree: parsed.data.worktree === true,
    hasBody: parsed.body.trim().length > 0,
  };
}

/**
 * Локальный провайдер задач: `todo/` и `done/` внутри `.task-manager/` в корне проекта.
 * Задача — Markdown-файл с YAML frontmatter; статус определяется каталогом.
 */
@Injectable()
export class LocalTaskProvider implements TaskProvider {
  readonly id = 'local';
  readonly source = 'local' as const;

  private taskRoot(rootReal: string): string {
    const root = path.join(rootReal, TASK_DIR_NAME);
    if (!isInside(rootReal, root)) {
      throw new BadRequestException('Некорректный путь задач');
    }
    return root;
  }

  private statusDir(rootReal: string, status: TaskStatus): string {
    return path.join(this.taskRoot(rootReal), status);
  }

  private taskFilePath(rootReal: string, status: TaskStatus, taskId: string): string {
    if (!isSafeTaskId(taskId)) {
      throw new BadRequestException('Некорректный идентификатор задачи');
    }
    const dir = this.statusDir(rootReal, status);
    const file = path.join(dir, `${taskId}.md`);
    if (!isInside(dir, file)) {
      throw new BadRequestException('Некорректный путь задачи');
    }
    return file;
  }

  private async readTaskFile(
    status: TaskStatus,
    filePath: string,
  ): Promise<ProjectTask | null> {
    let stat;
    try {
      stat = await fs.lstat(filePath);
    } catch {
      return null;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const size = Math.min(stat.size, TASK_MAX_FILE_BYTES);
    let content = '';
    if (size > 0) {
      const handle = await fs.open(filePath, 'r');
      try {
        const buffer = Buffer.alloc(size);
        const result = await handle.read(buffer, 0, size, 0);
        content = buffer.subarray(0, result.bytesRead).toString('utf8');
      } finally {
        await handle.close();
      }
    }
    return taskFromFile(status, path.basename(filePath), content, stat.mtimeMs);
  }

  private async findTask(
    rootReal: string,
    taskId: string,
  ): Promise<{ task: ProjectTask; filePath: string } | null> {
    for (const status of TASK_STATUSES) {
      const filePath = this.taskFilePath(rootReal, status, taskId);
      const task = await this.readTaskFile(status, filePath);
      if (task) return { task, filePath };
    }
    return null;
  }

  async list(projectPath: string): Promise<ProjectTask[]> {
    const rootReal = await realRoot(projectPath);
    const root = this.taskRoot(rootReal);
    const rootStat = await fs.lstat(root).catch(() => null);
    if (!rootStat?.isDirectory() || rootStat.isSymbolicLink()) return [];

    const tasks: ProjectTask[] = [];
    for (const status of TASK_STATUSES) {
      const dir = this.statusDir(rootReal, status);
      const dirStat = await fs.lstat(dir).catch(() => null);
      if (!dirStat?.isDirectory() || dirStat.isSymbolicLink()) continue;
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      const files = entries
        .filter(
          (entry) =>
            entry.isFile() &&
            !entry.isSymbolicLink() &&
            entry.name.toLowerCase().endsWith('.md'),
        )
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
      for (const fileName of files) {
        if (tasks.length >= TASK_MAX_COUNT) break;
        const filePath = path.join(dir, fileName);
        if (!isInside(rootReal, filePath)) continue;
        const task = await this.readTaskFile(status, filePath);
        if (task) tasks.push(task);
      }
      if (tasks.length >= TASK_MAX_COUNT) break;
    }

    return tasks.sort((a, b) => {
      const dateDiff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
      if (dateDiff !== 0) return dateDiff;
      return a.id.localeCompare(b.id);
    });
  }

  async create(projectPath: string, input: TaskCreateInput): Promise<ProjectTask> {
    const rootReal = await realRoot(projectPath);
    const root = this.taskRoot(rootReal);
    const status: TaskStatus = input.status === 'done' ? 'done' : 'todo';
    // worktree-флаг создаётся вместе с задачей (обычно UI переключает его отдельно).
    const dir = this.statusDir(rootReal, status);
    await fs.mkdir(dir, { recursive: true });

    const title =
      typeof input.title === 'string' && input.title.trim() ? input.title.trim() : 'Новая задача';
    const priority = normalizePriority(input.priority);
    const spec = normalizeSpecPaths(input.spec);
    const now = new Date();
    const createdAt = now.toISOString();
    const baseId = formatTaskId(now);

    let taskId = baseId;
    let filePath = this.taskFilePath(rootReal, status, taskId);
    for (let suffix = 2; suffix < 1000; suffix += 1) {
      const existsInTodo = await fs
        .stat(this.taskFilePath(rootReal, 'todo', taskId))
        .then(() => true)
        .catch(() => false);
      const existsInDone = await fs
        .stat(this.taskFilePath(rootReal, 'done', taskId))
        .then(() => true)
        .catch(() => false);
      if (!existsInTodo && !existsInDone) break;
      taskId = `${baseId}-${suffix}`;
      filePath = this.taskFilePath(rootReal, status, taskId);
    }

    const content = serializeNewTaskFile({
      title,
      priority,
      createdAt,
      spec,
      worktree: input.worktree === true,
      type: input.type,
      scope: input.scope,
      body: input.body,
    });
    await fs.writeFile(filePath, content, { encoding: 'utf8', flag: 'wx' });
    const stat = await fs.stat(filePath);
    return taskFromFile(status, `${taskId}.md`, content, stat.mtimeMs);
  }

  async update(
    projectPath: string,
    taskId: string,
    _task: ProjectTask,
    changes: TaskUpdateInput,
  ): Promise<ProjectTask> {
    const rootReal = await realRoot(projectPath);
    if (!isSafeTaskId(taskId)) {
      throw new BadRequestException('Некорректный идентификатор задачи');
    }
    const found = await this.findTask(rootReal, taskId);
    if (!found || found.task.source !== 'local') {
      throw new NotFoundException('Задача не найдена');
    }

    let currentStatus = found.task.status;
    let currentPath = found.filePath;

    if (changes.status !== undefined && changes.status !== currentStatus) {
      const targetPath = this.taskFilePath(rootReal, changes.status, taskId);
      const targetExists = await fs
        .stat(targetPath)
        .then(() => true)
        .catch(() => false);
      if (targetExists) {
        throw new ConflictException({
          message: 'Задача с таким ID уже существует в целевом статусе',
          code: 'TASK_EXISTS',
        });
      }
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.rename(currentPath, targetPath);
      currentPath = targetPath;
      currentStatus = changes.status;
    }

    const writeWorktree =
      changes.worktree !== undefined && changes.worktree !== found.task.worktree;
    const writeType = changes.type !== undefined;
    const writeScope = changes.scope !== undefined;
    if (writeWorktree || writeType || writeScope) {
      const raw = await fs.readFile(currentPath, 'utf8');
      let next = raw;
      if (writeWorktree && changes.worktree !== undefined) {
        next = setTaskWorktreeInContent(next, changes.worktree);
      }
      if (writeType) {
        next = setTaskMetaFieldInContent(
          next,
          'type',
          normalizeTaskType(changes.type),
        );
      }
      if (writeScope) {
        next = setTaskMetaFieldInContent(
          next,
          'scope',
          normalizeTaskScope(changes.scope),
        );
      }
      if (next !== raw) {
        await fs.writeFile(currentPath, next, 'utf8');
      }
    }

    const updated = await this.readTaskFile(currentStatus, currentPath);
    if (!updated) throw new NotFoundException('Задача не найдена после обновления');
    return updated;
  }

  async remove(projectPath: string, task: ProjectTask): Promise<void> {
    const rootReal = await realRoot(projectPath);
    if (!isSafeTaskId(task.id)) {
      throw new BadRequestException('Некорректный идентификатор задачи');
    }
    const found = await this.findTask(rootReal, task.id);
    if (!found || found.task.source !== 'local') {
      throw new NotFoundException('Задача не найдена');
    }
    await fs.unlink(found.filePath);
  }
}
