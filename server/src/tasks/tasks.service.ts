import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import type { TaskDefaultsSettings } from '@dev-brain/language-core';
import { ProjectSettingsService } from '../languages/registry/project-settings.service';
import { ProjectsService } from '../projects/projects.service';
import { Session } from '../entities/session.entity';
import { SessionRun, SessionRunStatus } from '../entities/session-run.entity';
import { LocalTaskProvider } from './local-task.provider';
import type {
  ProjectTask,
  TaskCreateInput,
  TaskExecutionSession,
  TaskProvider,
  TaskUpdateInput,
} from './task.types';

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
    const executions = await this.activeTaskExecutions(project.id);
    return { tasks: this.applyExecutionStatus(tasks, executions) };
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
    const executions = await this.activeTaskExecutions(project.id);
    return this.applyExecutionStatus([updated], executions)[0] ?? updated;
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

  private applyExecutionStatus(
    tasks: ProjectTask[],
    executions: Map<string, TaskExecutionSession>,
  ): ProjectTask[] {
    if (executions.size === 0) {
      return tasks.map((task) =>
        task.executingSession === null ? task : { ...task, executingSession: null },
      );
    }
    return tasks.map((task) => {
      const execution = executions.get(task.id) ?? null;
      if (task.status === 'done') {
        return { ...task, executingSession: null };
      }
      if (!execution) {
        return task.executingSession === null
          ? task
          : { ...task, executingSession: null };
      }
      return { ...task, status: 'in-progress', executingSession: execution };
    });
  }
}
