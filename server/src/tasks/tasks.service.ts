import { Injectable, NotFoundException } from '@nestjs/common';
import type { TaskDefaultsSettings } from '@dev-brain/language-core';
import { ProjectSettingsService } from '../languages/registry/project-settings.service';
import { ProjectsService } from '../projects/projects.service';
import { LocalTaskProvider } from './local-task.provider';
import type {
  ProjectTask,
  TaskCreateInput,
  TaskProvider,
  TaskUpdateInput,
} from './task.types';

/**
 * Фасад таск-менеджера: агрегирует провайдеров задач (сейчас локальный `.task-manager`).
 * Внешние провайдеры (Jira и др.) добавляются сюда без изменения REST-контракта и UI.
 */
@Injectable()
export class TasksService {
  private readonly providers: TaskProvider[];

  constructor(
    private readonly projects: ProjectsService,
    private readonly projectSettings: ProjectSettingsService,
    private readonly localProvider: LocalTaskProvider,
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
    return { tasks };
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
    return provider.update(project.path, taskId, task, changes);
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
}
