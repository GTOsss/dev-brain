import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { promises as fs } from 'fs';
import * as path from 'path';
import { In, Repository } from 'typeorm';
import type { TaskDefaultsSettings } from '@dev-brain/language-core';
import { ProjectSettingsService } from '../languages/registry/project-settings.service';
import { ProjectsService } from '../projects/projects.service';
import { Session } from '../entities/session.entity';
import { SessionRun, SessionRunStatus } from '../entities/session-run.entity';
import { LocalTaskProvider } from './local-task.provider';
import {
  TASK_DIR_NAME,
  TASK_MAX_FILE_BYTES,
  normalizeTaskStatus,
  parseTaskFrontmatter,
} from './task-frontmatter';
import type {
  ProjectTask,
  TaskCreateInput,
  TaskExecutionSession,
  TaskProvider,
  TaskUpdateInput,
  TaskWorktreeDone,
} from './task.types';

const SAFE_TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function isSafeWorktreeTaskId(taskId: string): boolean {
  return SAFE_TASK_ID_RE.test(taskId) && !taskId.includes('..');
}

interface WorktreeTaskDoneCacheEntry {
  mtimeMs: number;
  size: number;
  done: boolean;
}

/**
 * Фасад таск-менеджера: агрегирует провайдеров задач (сейчас локальный `.task-manager`).
 * Внешние провайдеры (Jira и др.) добавляются сюда без изменения REST-контракта и UI.
 *
 * Сервер — источник истины по эффективному статусу: пока с задачей работает AI-сессия
 * (активный прогон `session_runs`), задача получает статус `in-progress` и ссылку на
 * сессию-исполнителя. Файл задачи при этом не переписывается — после завершения прогона
 * статус возвращается к значению из frontmatter.
 */
@Injectable()
export class TasksService {
  private readonly providers: TaskProvider[];
  /**
   * Кэш результата чтения файла задачи из worktree по `mtimeMs`/`size`:
   * признак «done в worktree» вычисляется на каждом `GET /tasks`, но файл
   * перечитывается только при изменении (stat каждого кандидата остаётся).
   */
  private readonly worktreeDoneCache = new Map<string, WorktreeTaskDoneCacheEntry>();

  constructor(
    private readonly projects: ProjectsService,
    private readonly projectSettings: ProjectSettingsService,
    private readonly localProvider: LocalTaskProvider,
    @InjectRepository(Session) private readonly sessionsRepo: Repository<Session>,
    @InjectRepository(SessionRun) private readonly runsRepo: Repository<SessionRun>,
  ) {
    this.providers = [this.localProvider];
  }

  async list(ownerId: string, projectId: string): Promise<{ tasks: ProjectTask[] }> {
    const project = await this.projects.findOne(ownerId, projectId);
    const lists = await Promise.all(
      this.providers.map((provider) => provider.list(project.path).catch(() => [])),
    );
    const tasks = lists
      .flat()
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    const [executions, worktreeDone] = await Promise.all([
      this.activeTaskExecutions(project.id),
      this.worktreeDoneTasks(project.id, tasks),
    ]);
    return { tasks: this.applyEffectiveStatus(tasks, executions, worktreeDone) };
  }

  async create(
    ownerId: string,
    projectId: string,
    input: TaskCreateInput,
  ): Promise<ProjectTask> {
    const project = await this.projects.findOne(ownerId, projectId);
    const provider = this.providerForSource('local');
    const defaults = await this.taskDefaultsFor(project.path);
    const merged: TaskCreateInput = { ...input };
    if (merged.status === undefined && defaults.status !== undefined) {
      merged.status = defaults.status;
    }
    if (merged.priority === undefined && defaults.priority !== undefined) {
      merged.priority = defaults.priority;
    }
    if (merged.worktree === undefined && typeof defaults.worktree === 'boolean') {
      merged.worktree = defaults.worktree;
    }
    if (merged.type === undefined && typeof defaults.type === 'string') {
      merged.type = defaults.type;
    }
    if (
      merged.scope === undefined &&
      (typeof defaults.scope === 'string' || defaults.scope === null)
    ) {
      merged.scope = defaults.scope;
    }
    if (merged.body === undefined && typeof defaults.body === 'string') {
      merged.body = defaults.body;
    }
    return provider.create(project.path, merged);
  }

  private async taskDefaultsFor(projectPath: string): Promise<TaskDefaultsSettings> {
    try {
      const settings = await this.projectSettings.getEffective(projectPath);
      return settings.tasks?.defaults ?? {};
    } catch {
      return {};
    }
  }

  async update(
    ownerId: string,
    projectId: string,
    taskId: string,
    changes: TaskUpdateInput,
  ): Promise<ProjectTask> {
    const project = await this.projects.findOne(ownerId, projectId);
    const task = await this.findTask(project.path, taskId);
    const provider = this.providerForSource(task.source);
    const updated = await provider.update(project.path, taskId, task, changes);
    const [executions, worktreeDone] = await Promise.all([
      this.activeTaskExecutions(project.id),
      this.worktreeDoneTasks(project.id, [updated]),
    ]);
    return this.applyEffectiveStatus([updated], executions, worktreeDone)[0] ?? updated;
  }

  async remove(ownerId: string, projectId: string, taskId: string): Promise<{ ok: true }> {
    const project = await this.projects.findOne(ownerId, projectId);
    const task = await this.findTask(project.path, taskId);
    const provider = this.providerForSource(task.source);
    await provider.remove(project.path, task);
    return { ok: true };
  }

  private providerForSource(source: string): TaskProvider {
    const provider = this.providers.find((item) => item.source === source);
    if (!provider) {
      throw new NotFoundException('Провайдер задач для этого источника не подключён');
    }
    return provider;
  }

  private async findTask(projectPath: string, taskId: string): Promise<ProjectTask> {
    const lists = await Promise.all(
      this.providers.map((provider) => provider.list(projectPath).catch(() => [])),
    );
    const task = lists.flat().find((item) => item.id === taskId);
    if (!task) throw new NotFoundException('Задача не найдена');
    return task;
  }

  /**
   * Задачи, которыми прямо сейчас занимаются активные AI-сессии проекта:
   * `taskId → { id сессии, заголовок }`. Источники ссылок — `session.origin.tasks`
   * (`/.task-manager/...`) и `session.worktree.taskId`.
   */
  private async activeTaskExecutions(
    projectId: string,
  ): Promise<Map<string, TaskExecutionSession>> {
    const result = new Map<string, TaskExecutionSession>();
    try {
      const runs = await this.runsRepo.find({
        where: { status: In([SessionRunStatus.STARTING, SessionRunStatus.RUNNING]) },
        order: { createdAt: 'ASC' },
      });
      if (runs.length === 0) return result;
      const sessionIds: string[] = [];
      for (const run of runs) {
        if (!sessionIds.includes(run.sessionId)) sessionIds.push(run.sessionId);
      }
      const sessions = await this.sessionsRepo.find({
        where: { id: In(sessionIds), projectId },
      });
      const byId = new Map(sessions.map((session) => [session.id, session]));
      for (const run of runs) {
        const session = byId.get(run.sessionId);
        if (!session) continue;
        const execution: TaskExecutionSession = {
          id: session.id,
          title: session.title || 'AI-сессия',
        };
        for (const taskId of this.sessionTaskIds(session)) {
          if (!result.has(taskId)) result.set(taskId, execution);
        }
      }
    } catch {
      // Без активных прогонов статусы остаются как в файлах.
    }
    return result;
  }

  private sessionTaskIds(session: Session): string[] {
    const ids: string[] = [];
    const add = (id: string | null) => {
      if (id && !ids.includes(id)) ids.push(id);
    };
    for (const token of session.origin?.tasks ?? []) {
      const match = /\/([^/]+)\.md$/i.exec(token);
      add(match?.[1] ?? null);
    }
    add(session.worktree?.taskId ?? null);
    return ids;
  }

  /**
   * Задачи, отмеченные `status: done` в файле `.task-manager/<id>.md` активного
   * (не вмерженного и не потерянного) worktree AI-сессии проекта, при условии что
   * в основной папке задача ещё не `done`. `taskId → { сессия, ветка }`.
   * При нескольких подходящих worktree выбирается самый свежий по `createdAt`
   * worktree (при равенстве — по id сессии). Ошибки чтения не ломают список.
   */
  private async worktreeDoneTasks(
    projectId: string,
    tasks: ProjectTask[],
  ): Promise<Map<string, TaskWorktreeDone>> {
    const result = new Map<string, TaskWorktreeDone>();
    const candidates = new Set(
      tasks
        .filter((task) => task.status !== 'done' && task.source === 'local')
        .map((task) => task.id),
    );
    if (candidates.size === 0) return result;
    try {
      const sessions = await this.sessionsRepo.find({ where: { projectId } });
      const active = sessions
        .filter(
          (session) =>
            Boolean(session.worktree?.path) &&
            !session.worktree?.mergedAt &&
            !session.worktree?.missingAt,
        )
        .sort((a, b) => {
          const aTime = Date.parse(a.worktree?.createdAt ?? '') || 0;
          const bTime = Date.parse(b.worktree?.createdAt ?? '') || 0;
          if (bTime !== aTime) return bTime - aTime;
          const aSessionTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
          const bSessionTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
          if (bSessionTime !== aSessionTime) return bSessionTime - aSessionTime;
          return a.id.localeCompare(b.id);
        });
      for (const session of active) {
        const worktree = session.worktree;
        if (!worktree?.path) continue;
        const taskIds = this.sessionTaskIds(session).filter(
          (taskId) => candidates.has(taskId) && !result.has(taskId),
        );
        if (taskIds.length === 0) continue;
        const doneFlags = await Promise.all(
          taskIds.map((taskId) =>
            this.isWorktreeTaskDone(worktree.path as string, taskId),
          ),
        );
        for (let index = 0; index < taskIds.length; index += 1) {
          if (!doneFlags[index]) continue;
          const taskId = taskIds[index];
          if (result.has(taskId)) continue;
          result.set(taskId, {
            sessionId: session.id,
            sessionTitle: session.title || 'AI-сессия',
            branch: worktree.branch,
          });
        }
      }
    } catch {
      // Без доступа к сессиям/worktree признак просто не выставляется.
    }
    return result;
  }

  /** Читает `status` файла задачи в worktree; отсутствие/ошибка/невалидность → false. */
  private async isWorktreeTaskDone(
    worktreePath: string,
    taskId: string,
  ): Promise<boolean> {
    if (!isSafeWorktreeTaskId(taskId)) return false;
    const filePath = path.join(worktreePath, TASK_DIR_NAME, `${taskId}.md`);
    let stat;
    try {
      stat = await fs.lstat(filePath);
    } catch {
      this.worktreeDoneCache.delete(filePath);
      return false;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      this.worktreeDoneCache.delete(filePath);
      return false;
    }
    const cached = this.worktreeDoneCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.done;
    }
    try {
      const size = Math.min(stat.size, TASK_MAX_FILE_BYTES);
      let content = '';
      if (size > 0) {
        const handle = await fs.open(filePath, 'r');
        try {
          const buffer = Buffer.alloc(size);
          const read = await handle.read(buffer, 0, size, 0);
          content = buffer.subarray(0, read.bytesRead).toString('utf8');
        } finally {
          await handle.close();
        }
      }
      const parsed = parseTaskFrontmatter(content);
      const done = normalizeTaskStatus(parsed.data.status) === 'done';
      if (this.worktreeDoneCache.size > 1000) this.worktreeDoneCache.clear();
      this.worktreeDoneCache.set(filePath, {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        done,
      });
      return done;
    } catch {
      this.worktreeDoneCache.delete(filePath);
      return false;
    }
  }

  /**
   * Приоритет эффективных признаков: `done` в основной папке → без исполнителя
   * и без worktree-признака; активный прогон → `in-progress` + `executingSession`
   * (worktreeDone скрывается); иначе — `status` из файла + `worktreeDone`.
   */
  private applyEffectiveStatus(
    tasks: ProjectTask[],
    executions: Map<string, TaskExecutionSession>,
    worktreeDone: Map<string, TaskWorktreeDone>,
  ): ProjectTask[] {
    return tasks.map((task) => {
      if (task.status === 'done') {
        return task.executingSession === null && task.worktreeDone === null
          ? task
          : { ...task, executingSession: null, worktreeDone: null };
      }
      const execution = executions.get(task.id) ?? null;
      if (execution) {
        return {
          ...task,
          status: 'in-progress',
          executingSession: execution,
          worktreeDone: null,
        };
      }
      const doneInWorktree = worktreeDone.get(task.id) ?? null;
      if (task.executingSession === null && task.worktreeDone === null) {
        if (doneInWorktree === null) return task;
        return { ...task, worktreeDone: doneInWorktree };
      }
      return { ...task, executingSession: null, worktreeDone: doneInWorktree };
    });
  }
}
