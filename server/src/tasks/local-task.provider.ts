import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { promises as fs } from 'fs';
import type { Dirent } from 'fs';
import * as path from 'path';
import {
  DEFAULT_TASK_STATUS,
  LEGACY_TASK_STATUS_DIRS,
  TASK_DIR_NAME,
  TASK_MAX_COUNT,
  TASK_MAX_FILE_BYTES,
  normalizePriority,
  normalizeSpecPaths,
  normalizeTaskScope,
  normalizeTaskStatus,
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

interface TaskFileCandidate {
  fileName: string;
  filePath: string;
  /** Путь от корня проекта: `.task-manager/<id>.md` или легаси `.task-manager/todo/<id>.md`. */
  relativePath: string;
  /** Статус, если в файле нет поля `status` (каталог легаси или `draft` для корня). */
  fallbackStatus: TaskStatus;
}

function taskFromFile(
  candidate: TaskFileCandidate,
  content: string,
  mtimeMs: number,
): ProjectTask {
  const id = candidate.fileName.replace(/\.md$/i, '');
  const parsed = parseTaskFrontmatter(content);
  const title = parsed.data.title || id;
  const status = parsed.data.status ?? candidate.fallbackStatus;
  return {
    id,
    path: candidate.relativePath,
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
 * Локальный провайдер задач: Markdown-файлы в `.task-manager/` в корне проекта.
 * Статус хранится в поле `status` frontmatter (`draft`/`ready`/`done`); легаси-каталоги
 * `todo/` и `done/` читаются как fallback, если поля `status` в файле нет.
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

  private taskFilePath(rootReal: string, dirName: string | null, taskId: string): string {
    if (!isSafeTaskId(taskId)) {
      throw new BadRequestException('Некорректный идентификатор задачи');
    }
    const root = this.taskRoot(rootReal);
    const dir = dirName ? path.join(root, dirName) : root;
    const file = path.join(dir, `${taskId}.md`);
    if (!isInside(root, file)) {
      throw new BadRequestException('Некорректный путь задачи');
    }
    return file;
  }

  private candidate(rootReal: string, dirName: string | null, fileName: string): TaskFileCandidate {
    const root = this.taskRoot(rootReal);
    const dir = dirName ? path.join(root, dirName) : root;
    const filePath = path.join(dir, fileName);
    if (!isInside(root, filePath)) {
      throw new BadRequestException('Некорректный путь задачи');
    }
    const fallbackStatus: TaskStatus = dirName
      ? LEGACY_TASK_STATUS_DIRS.find((item) => item.dir === dirName)?.fallbackStatus ??
        DEFAULT_TASK_STATUS
      : DEFAULT_TASK_STATUS;
    return {
      fileName,
      filePath,
      relativePath: dirName
        ? `${TASK_DIR_NAME}/${dirName}/${fileName}`
        : `${TASK_DIR_NAME}/${fileName}`,
      fallbackStatus,
    };
  }

  private async readCandidate(candidate: TaskFileCandidate): Promise<ProjectTask | null> {
    let stat;
    try {
      stat = await fs.lstat(candidate.filePath);
    } catch {
      return null;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const size = Math.min(stat.size, TASK_MAX_FILE_BYTES);
    let content = '';
    if (size > 0) {
      const handle = await fs.open(candidate.filePath, 'r');
      try {
        const buffer = Buffer.alloc(size);
        const result = await handle.read(buffer, 0, size, 0);
        content = buffer.subarray(0, result.bytesRead).toString('utf8');
      } finally {
        await handle.close();
      }
    }
    return taskFromFile(candidate, content, stat.mtimeMs);
  }

  private async listCandidates(
    rootReal: string,
    dirName: string | null,
  ): Promise<TaskFileCandidate[]> {
    const root = this.taskRoot(rootReal);
    const dir = dirName ? path.join(root, dirName) : root;
    const dirStat = await fs.lstat(dir).catch(() => null);
    if (!dirStat?.isDirectory() || dirStat.isSymbolicLink()) return [];
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries
      .filter(
        (entry) =>
          entry.isFile() &&
          !entry.isSymbolicLink() &&
          entry.name.toLowerCase().endsWith('.md'),
      )
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
      .map((fileName) => this.candidate(rootReal, dirName, fileName));
  }

  private async findTask(
    rootReal: string,
    taskId: string,
  ): Promise<{ task: ProjectTask; filePath: string } | null> {
    const dirs: Array<string | null> = [null, ...LEGACY_TASK_STATUS_DIRS.map((item) => item.dir)];
    for (const dirName of dirs) {
      const filePath = this.taskFilePath(rootReal, dirName, taskId);
      const fileName = `${taskId}.md`;
      const task = await this.readCandidate(this.candidate(rootReal, dirName, fileName));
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
    const dirs: Array<string | null> = [null, ...LEGACY_TASK_STATUS_DIRS.map((item) => item.dir)];
    for (const dirName of dirs) {
      const candidates = await this.listCandidates(rootReal, dirName);
      for (const candidate of candidates) {
        if (tasks.length >= TASK_MAX_COUNT) break;
        if (!isInside(rootReal, candidate.filePath)) continue;
        const task = await this.readCandidate(candidate);
        if (task && !tasks.some((item) => item.id === task.id)) tasks.push(task);
      }
      if (tasks.length >= TASK_MAX_COUNT) break;
    }

    return tasks.sort((a, b) => {
      const dateDiff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
      if (dateDiff !== 0) return dateDiff;
      return a.id.localeCompare(b.id);
    });
  }

  private async taskIdExists(rootReal: string, taskId: string): Promise<boolean> {
    const dirs: Array<string | null> = [null, ...LEGACY_TASK_STATUS_DIRS.map((item) => item.dir)];
    for (const dirName of dirs) {
      const exists = await fs
        .stat(this.taskFilePath(rootReal, dirName, taskId))
        .then(() => true)
        .catch(() => false);
      if (exists) return true;
    }
    return false;
  }

  async create(projectPath: string, input: TaskCreateInput): Promise<ProjectTask> {
    const rootReal = await realRoot(projectPath);
    const root = this.taskRoot(rootReal);
    const status = normalizeTaskStatus(input.status);
    // Новые задачи хранятся плоско в `.task-manager/`, статус — полем frontmatter.
    await fs.mkdir(root, { recursive: true });

    const title =
      typeof input.title === 'string' && input.title.trim() ? input.title.trim() : 'Новая задача';
    const priority = normalizePriority(input.priority);
    const spec = normalizeSpecPaths(input.spec);
    const now = new Date();
    const createdAt = now.toISOString();
    const baseId = formatTaskId(now);

    let taskId = baseId;
    for (let suffix = 2; suffix < 1000; suffix += 1) {
      if (!(await this.taskIdExists(rootReal, taskId))) break;
      taskId = `${baseId}-${suffix}`;
    }

    const content = serializeNewTaskFile({
      title,
      status,
      priority,
      createdAt,
      spec,
      worktree: input.worktree === true,
      type: input.type,
      scope: input.scope,
      body: input.body,
    });
    const candidate = this.candidate(rootReal, null, `${taskId}.md`);
    await fs.writeFile(candidate.filePath, content, { encoding: 'utf8', flag: 'wx' });
    const stat = await fs.stat(candidate.filePath);
    return taskFromFile(candidate, content, stat.mtimeMs);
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

    const writeStatus = changes.status !== undefined;
    const writeWorktree =
      changes.worktree !== undefined && changes.worktree !== found.task.worktree;
    const writeType = changes.type !== undefined;
    const writeScope = changes.scope !== undefined;
    if (writeStatus || writeWorktree || writeType || writeScope) {
      const raw = await fs.readFile(found.filePath, 'utf8');
      let next = raw;
      if (writeStatus && changes.status !== undefined) {
        next = setTaskMetaFieldInContent(next, 'status', normalizeTaskStatus(changes.status));
      }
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
        await fs.writeFile(found.filePath, next, 'utf8');
      }
    }

    const updated = await this.findTask(rootReal, taskId);
    if (!updated) throw new NotFoundException('Задача не найдена после обновления');
    return updated.task;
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
