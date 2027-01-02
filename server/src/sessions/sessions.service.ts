import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import * as path from 'path';
import { In, Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { Session } from '../entities/session.entity';
import { Message, MessageRole } from '../entities/message.entity';
import { SessionRun, SessionRunStatus } from '../entities/session-run.entity';
import { Project } from '../entities/project.entity';
import { User } from '../entities/user.entity';
import { CreateSessionDto } from './dto/create-session.dto';
import { UpdateSessionDto } from './dto/update-session.dto';
import { HarnessPresetsService } from '../harness/harness-presets.service';
import { HarnessRunnerService } from '../opencode/harness-runner.service';
import { OpencodeService } from '../opencode/opencode.service';
import type {
  MessageMeta,
  OpencodeAction,
  OpencodeActionComment,
} from '../opencode/opencode.types';
import { sanitizeForStorage, stripNullChars } from '../common/sanitize';
import { buildSessionOrigin, type SessionOrigin } from './session-origin';
import { WorktreesService } from '../worktrees/worktrees.service';
import { WorktreeMergeJobsService } from '../worktrees/worktree-merge-jobs.service';
import {
  MergeJobError,
  isTerminalStage,
} from '../worktrees/worktree-merge.engine';
import {
  WorktreeMergeException,
  buildMergeErrorBody,
  mergeErrorException,
} from '../worktrees/worktree-merge.exception';
import {
  saveConflictFile as saveConflictFileState,
  toConflictSummary,
  toFileDetails,
} from '../worktrees/worktree-conflict';
import type {
  SessionWorktree,
  WorktreeConflictFileDetails,
  WorktreeConflictFileSaveInput,
  WorktreeConflictState,
  WorktreeConflictStoredFile,
  WorktreeConflictSummary,
  WorktreeMergeAllInput,
  WorktreeMergeAllResult,
  WorktreeMergeBatch,
  WorktreeMergeBatchBlocked,
  WorktreeMergeBatchEntry,
  WorktreeMergeErrorBody,
  WorktreeMergeJob,
  WorktreeMergeResult,
  WorktreeMergeSessionChange,
  WorktreeMergeStatus,
  WorktreePendingMergeItem,
} from '../worktrees/worktree.types';
import {
  buildWorktreeCommitMessageVars,
  renderWorktreeCommitMessage,
  WORKTREE_COMMIT_MESSAGE_TEMPLATE,
} from '../worktrees/worktree-commit-message';
import { ProjectSettingsService } from '../languages/registry/project-settings.service';
import { TasksService } from '../tasks/tasks.service';
import type { ProjectTask } from '../tasks/task.types';
import { isTaskEligibleForTaskWorktree } from './task-worktree';
import { SessionAttachmentsService } from './session-attachments.service';
import { removeSnapshotRef } from '../worktrees/worktree-snapshot';
import {
  buildWorktreeMergePreview,
  getWorktreeMergePreviewFileDetails,
} from '../worktrees/worktree-preview';
import {
  getWorktreeDiffSummary,
  getWorktreeFileDiff,
  getWorktreeFileDiffContents,
} from '../worktrees/worktree-diff';

/** Сколько ждём завершения останавливаемого воркера при удалении чата. */
const DELETE_ACTIVE_RUN_TIMEOUT_MS = 10_000;
const DELETE_ACTIVE_RUN_POLL_MS = 100;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

@Injectable()
export class SessionsService implements OnModuleInit {
  /**
   * Идущие операции с worktree по сессии (создание/отмена): отправка сообщения
   * ждёт их завершения, чтобы harness не стартовал в основном каталоге, пока
   * ветка ещё создаётся или отменяется. Операции одной сессии сериализуются.
   */
  private readonly pendingWorktreeCreations = new Map<string, Promise<unknown>>();
  /** Очередь сохранений черновиков конфликта (read-modify-write одного файла состояния). */
  private readonly conflictSaveQueues = new Map<string, Promise<unknown>>();
  /** Очередь batch-мержей по пути проекта (одновременно обрабатывается один batch). */
  private readonly batchQueues = new Map<string, Promise<unknown>>();
  /** Рассылка `session:updated`/`tasks:changed` после batch-мержа (регистрирует gateway). */
  private worktreeMergeNotifier:
    | ((
        ownerId: string,
        projectId: string,
        changed: WorktreeMergeSessionChange[],
      ) => void)
    | null = null;

  /** Регистрирует обработчик уведомлений о изменениях сессий после batch-мержа. */
  setWorktreeMergeNotifier(
    notifier: (ownerId: string, projectId: string, changed: WorktreeMergeSessionChange[]) => void,
  ): void {
    this.worktreeMergeNotifier = notifier;
  }

  constructor(
    @InjectRepository(Session) private readonly sessions: Repository<Session>,
    @InjectRepository(Message) private readonly messages: Repository<Message>,
    @InjectRepository(SessionRun) private readonly runs: Repository<SessionRun>,
    @InjectRepository(Project) private readonly projects: Repository<Project>,
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly harnessPresets: HarnessPresetsService,
    private readonly worktrees: WorktreesService,
    private readonly mergeJobs: WorktreeMergeJobsService,
    private readonly projectSettings: ProjectSettingsService,
    private readonly tasks: TasksService,
    private readonly harnessRuns: HarnessRunnerService,
    private readonly opencode: OpencodeService,
    private readonly attachments: SessionAttachmentsService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.recoverAllWorktreeMerges().catch(() => undefined);
    void this.recoverWorktreeMergeBatches().catch(() => undefined);
  }

  async findAll(ownerId: string, projectId?: string) {
    const sessions = await this.sessions.find({
      where: projectId ? { ownerId, projectId } : { ownerId },
      order: { createdAt: 'DESC' },
    });
    await this.backfillOrigins(sessions);
    return sessions;
  }

  /**
   * Дозаполняет `origin` у старых сессий по первому пользовательскому
   * сообщению (одна выборка сообщений на все сессии без origin).
   */
  private async backfillOrigins(sessions: Session[]): Promise<void> {
    const missingIds = sessions.filter((session) => !session.origin).map((session) => session.id);
    if (missingIds.length === 0) return;
    let firstMessages: Message[];
    try {
      firstMessages = await this.messages.find({
        where: { sessionId: In(missingIds), role: MessageRole.USER },
        order: { createdAt: 'ASC' },
      });
    } catch {
      return;
    }
    const firstBySession = new Map<string, string>();
    for (const message of firstMessages) {
      if (!firstBySession.has(message.sessionId)) {
        firstBySession.set(message.sessionId, message.content);
      }
    }
    for (const session of sessions) {
      if (session.origin) continue;
      const first = firstBySession.get(session.id);
      if (first === undefined) continue;
      const origin = buildSessionOrigin(first);
      try {
        await this.sessions.update({ id: session.id }, { origin });
        session.origin = origin;
      } catch {
        // дозаполнение не критично для списка
      }
    }
  }

  async setSessionOrigin(sessionId: string, origin: SessionOrigin): Promise<void> {
    await this.sessions.update({ id: sessionId }, { origin });
  }

  async setSessionWorktree(sessionId: string, worktree: SessionWorktree): Promise<void> {
    await this.sessions.update({ id: sessionId }, { worktree });
  }

  /** Меняет признак непрочитанного ответа сессии (серверные события прогона). */
  async setSessionUnread(sessionId: string, unread: boolean): Promise<void> {
    await this.sessions.update({ id: sessionId }, { unread });
  }

  /** Помечает сессию как подготовку к работе (черновик задачи) на всю её жизнь. */
  async setSessionPreparation(sessionId: string, preparation: boolean): Promise<void> {
    await this.sessions.update({ id: sessionId }, { preparation });
  }

  /** Ставит операцию с worktree в очередь сессии (операции сериализуются). */
  private enqueueWorktreeOp<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.pendingWorktreeCreations.get(sessionId);
    const run = (previous ? previous.catch(() => undefined) : Promise.resolve()).then(task);
    const tracked = run.catch(() => undefined);
    this.pendingWorktreeCreations.set(sessionId, tracked);
    void tracked.finally(() => {
      if (this.pendingWorktreeCreations.get(sessionId) === tracked) {
        this.pendingWorktreeCreations.delete(sessionId);
      }
    });
    return run;
  }

  /**
   * Включает режим отдельной ветки: вручную (без `taskId`) или по задаче с
   * флагом `worktree: true` (пред-создание из черновика композера, `taskId`).
   * Создаёт worktree сразу, чтобы пользователь видел ветку до первого
   * сообщения. В одной сессии допускается один worktree: если активный уже
   * есть (вручную или по другой задаче), он идемпотентно возвращается как
   * есть; если ветка уже использовалась (вмержена/потеряна), повторное
   * создание запрещено.
   */
  async enableWorktree(
    ownerId: string,
    sessionId: string,
    options?: { taskId?: string | null },
  ): Promise<{ session: Session; worktree: SessionWorktree }> {
    const taskId = options?.taskId?.trim() || null;
    return this.enqueueWorktreeOp(sessionId, () =>
      this.performEnableWorktree(ownerId, sessionId, taskId),
    );
  }

  /**
   * Отменяет пред-созданный worktree до отправки первого сообщения (удаляет
   * ветку/worktree и сбрасывает `session.worktree`). `disableAuto: true`
   * запоминает явный отказ пользователя от автоматической ветки (тумблер
   * выключен вручную); `disableAuto: false/undefined` — отмена из-за удаления
   * задачи из черновика и сброс отказа. Без активного worktree идемпотентно
   * применяет только флаг `worktreeDisabled`.
   */
  async cancelWorktree(
    ownerId: string,
    sessionId: string,
    options?: { disableAuto?: boolean },
  ): Promise<{ session: Session; worktree: null }> {
    return this.enqueueWorktreeOp(sessionId, () =>
      this.performCancelWorktree(ownerId, sessionId, options),
    );
  }

  /** Дожидается идущей операции с worktree сессии (создание/отмена), если она есть. */
  async waitForWorktreeCreation(sessionId: string): Promise<void> {
    const pending = this.pendingWorktreeCreations.get(sessionId);
    if (!pending) return;
    await pending.catch(() => undefined);
  }

  private async resolveTaskForWorktree(
    ownerId: string,
    projectId: string,
    sessionId: string,
    taskId: string,
  ): Promise<ProjectTask> {
    const { tasks } = await this.tasks.list(ownerId, projectId);
    const task = tasks.find((item) => item.id === taskId);
    if (!task) {
      throw new BadRequestException(
        `Задача ${taskId} не найдена в .task-manager — отдельную ветку создать нельзя`,
      );
    }
    if (!task.worktree) {
      throw new BadRequestException(
        `У задачи «${task.title || task.id}» (${task.id}) не включён флаг «Отдельная ветка» (worktree: true)`,
      );
    }
    if (!isTaskEligibleForTaskWorktree(task)) {
      const executor = task.executingSession;
      const executorId = executor?.id ?? null;
      if (executorId === sessionId) {
        throw new BadRequestException(
          `Задача «${task.title || task.id}» (${task.id}) уже выполняется этой сессией`,
        );
      }
      const who = executor
        ? `AI-сессия «${executor.title || executor.id}» (${executor.id})`
        : 'другая AI-сессия';
      throw new BadRequestException(
        `Задача «${task.title || task.id}» (${task.id}) уже находится в работе: её выполняет ${who}`,
      );
    }
    return task;
  }

  private async performEnableWorktree(
    ownerId: string,
    sessionId: string,
    taskId: string | null,
  ): Promise<{ session: Session; worktree: SessionWorktree }> {
    const { session, project } = await this.findOwnedWithProject(ownerId, sessionId);
    if (session.worktree) {
      const active = !session.worktree.mergedAt && !session.worktree.missingAt;
      if (active) {
        return { session, worktree: session.worktree };
      }
      throw new BadRequestException(
        'В этой сессии отдельная ветка уже использовалась — создайте новую сессию',
      );
    }
    const activeRun = await this.findActiveRunBySession(sessionId);
    if (activeRun) {
      throw new BadRequestException(
        'Сессия ещё выполняется — дождитесь завершения или остановите генерацию',
      );
    }

    const task = taskId
      ? await this.resolveTaskForWorktree(ownerId, project.id, sessionId, taskId)
      : null;
    const worktree = await this.worktrees.createForSession({
      sessionId,
      projectId: project.id,
      projectPath: project.path,
      taskId: task?.id ?? null,
      taskTitle: task?.title ?? null,
      taskType: task?.type ?? null,
      taskScope: task?.scope ?? null,
      sessionTitle: session.title,
      originText: session.origin?.text ?? null,
      projectName: project.name,
    });
    session.worktree = worktree;
    session.worktreeDisabled = false;
    const saved = await this.sessions.save(session);
    return { session: saved, worktree };
  }

  private async performCancelWorktree(
    ownerId: string,
    sessionId: string,
    options?: { disableAuto?: boolean },
  ): Promise<{ session: Session; worktree: null }> {
    const { session, project } = await this.findOwnedWithProject(ownerId, sessionId);
    const worktree = session.worktree;
    if (worktree) {
      if (worktree.mergedAt || worktree.missingAt) {
        throw new BadRequestException(
          'Отдельная ветка уже использовалась — отменить её нельзя',
        );
      }
      if (session.opencodeSessionId) {
        throw new BadRequestException(
          'Отдельную ветку можно отменить только до отправки первого сообщения',
        );
      }
      let userMessages = 0;
      try {
        userMessages = await this.messages.count({
          where: { sessionId, role: MessageRole.USER },
        });
      } catch {
        userMessages = 0;
      }
      if (userMessages > 0) {
        throw new BadRequestException(
          'Отдельную ветку можно отменить только до отправки первого сообщения',
        );
      }
      const activeRun = await this.findActiveRunBySession(sessionId);
      if (activeRun) {
        throw new BadRequestException(
          'Сессия ещё выполняется — дождитесь завершения или остановите генерацию',
        );
      }
      try {
        await this.worktrees.cleanup(project.path, worktree, sessionId);
      } catch {
        // Ошибки git при отмене не должны оставлять сессию с «залипшей» веткой:
        // запись сбрасываем, очистка best-effort.
      }
      session.worktree = null;
      session.worktreeDisabled = options?.disableAuto === true;
      const saved = await this.sessions.save(session);
      return { session: saved, worktree: null };
    }

    if (options?.disableAuto !== undefined) {
      const next = options.disableAuto === true;
      if (session.worktreeDisabled !== next) {
        session.worktreeDisabled = next;
        const saved = await this.sessions.save(session);
        return { session: saved, worktree: null };
      }
    }
    return { session, worktree: null };
  }

  /**
   * Вмерживает сессионную ветку worktree в основную ветку через detached
   * worker и помечает сессию. Идемпотентно: для уже вмерженной ветки
   * возвращает успешный результат без повторного мержа; повторный запрос во
   * время активного job'а той же сессии присоединяется к нему (single-flight).
   */
  private async findOwnedForMerge(ownerId: string, sessionId: string): Promise<Session> {
    try {
      return await this.findOwned(ownerId, sessionId);
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw mergeErrorException({
          code: 'NOT_FOUND',
          message: 'Сессия не найдена',
          stage: 'prepared',
          recoverable: false,
        });
      }
      throw error;
    }
  }

  async mergeWorktree(
    ownerId: string,
    sessionId: string,
  ): Promise<{ session: Session; merge: WorktreeMergeResult }> {
    const session = await this.findOwnedForMerge(ownerId, sessionId);
    const worktree = session.worktree;
    if (!worktree) {
      throw new WorktreeMergeException(
        buildMergeErrorBody({
          code: 'NOT_FOUND',
          message: 'У сессии нет отдельной ветки (worktree)',
          stage: 'prepared',
        }),
        400,
      );
    }
    if (worktree.mergedAt) {
      return {
        session,
        merge: this.alreadyMergedResult(worktree.branch),
      };
    }
    const activeRun = await this.findActiveRunBySession(sessionId);
    if (activeRun) {
      throw mergeErrorException({
        code: 'ACTIVE_RUN',
        message: 'Сессия ещё выполняется — дождитесь завершения или остановите генерацию',
        stage: 'prepared',
        recoverable: true,
      });
    }
    const project = await this.projects.findOne({
      where: { id: session.projectId, ownerId },
    });
    if (!project) {
      throw mergeErrorException({
        code: 'NOT_FOUND',
        message: 'Проект сессии не найден',
        stage: 'prepared',
        recoverable: false,
      });
    }

    // Дозавершаем/подчищаем прерванные job'ы проекта (в т.ч. после рестарта API),
    // не дожидаясь чужих живых worker'ов.
    const recovered = await this.mergeJobs.recoverProjectJobs(project.path, {
      waitAlive: false,
    });
    await this.applyRecoveredMergeJobs(project.path, recovered);

    const freshSession = await this.sessions.findOne({
      where: { id: sessionId, ownerId },
    });
    if (!freshSession) throw new NotFoundException('Сессия не найдена');
    if (freshSession.worktree?.mergedAt) {
      return {
        session: freshSession,
        merge: this.alreadyMergedResult(freshSession.worktree.branch),
      };
    }

    const activeConflict = await this.mergeJobs
      .findConflictByProject(project.path)
      .catch(() => null);
    if (activeConflict) {
      if (activeConflict.sessionId === sessionId) {
        throw this.conflictError(activeConflict);
      }
      throw mergeErrorException(
        {
          code: 'MERGE_IN_PROGRESS',
          message: `В проекте уже разрешается конфликт вмерживания ветки ${activeConflict.branch} (сессия ${activeConflict.sessionId}). Дождитесь завершения или отмените разрешение`,
          details: {
            conflictId: activeConflict.conflictId,
            jobId: null,
            sessionId: activeConflict.sessionId,
            branch: activeConflict.branch,
          },
          stage: 'squashed',
          recoverable: true,
        },
        activeConflict.conflictId,
      );
    }

    let job = await this.mergeJobs.getActiveJob(project.path);
    if (job) {
      if (job.sessionId !== sessionId) {
        throw this.mergeInProgressError(job.jobId, job.sessionId, job.branch, job.stage);
      }
    } else {
      const commitMessage = await this.buildCommitMessage(project, freshSession, worktree);
      try {
        job = await this.mergeJobs.startJob({
          sessionId,
          projectId: project.id,
          projectPath: project.path,
          worktree,
          commitMessage,
        });
      } catch (error) {
        if (error instanceof MergeJobError && error.code === 'MERGE_IN_PROGRESS') {
          const details = (error.details ?? {}) as {
            jobId?: string;
            sessionId?: string;
            branch?: string;
          };
          if (details.sessionId === sessionId && details.jobId) {
            // Конкурентный запрос той же сессии только что создал job —
            // присоединяемся к нему, а не запускаем второй git.
            const existing =
              (await this.mergeJobs.readJob(project.path, details.jobId)) ??
              (await this.mergeJobs.waitForJobFile(project.path, details.jobId, 3000));
            if (existing) {
              job = existing;
            } else {
              throw this.mergeInProgressError(
                details.jobId,
                details.sessionId,
                details.branch ?? null,
              );
            }
          } else {
            throw this.mergeInProgressError(
              details.jobId ?? error.jobId ?? null,
              details.sessionId ?? null,
              details.branch ?? null,
              error.stage,
            );
          }
        } else if (error instanceof MergeJobError) {
          throw mergeErrorException(
            {
              code: error.code,
              message: error.message,
              details: error.details,
              stage: error.stage,
              recoverable: error.recoverable,
            },
            error.jobId,
          );
        } else {
          throw error;
        }
      }
    }

    const finished = await this.mergeJobs.waitForJob(project.path, job.jobId);
    return this.finalizeMergeJob(project.path, sessionId, finished);
  }

  private conflictError(state: WorktreeConflictState): WorktreeMergeException {
    const conflictFiles = state.files.filter((file) => !file.autoMerged);
    const unresolved = conflictFiles.filter((file) => file.status !== 'resolved');
    const paths = conflictFiles.map((file) => file.path);
    return mergeErrorException(
      {
        code: 'CONFLICT',
        message: `Не удалось вмержить ветку ${state.branch}: конфликт изменений с основной веткой${
          paths.length ? ` (${paths.slice(0, 5).join(', ')})` : ''
        }`,
        details: {
          conflicts: paths,
          unresolved: unresolved.map((file) => file.path),
          conflictId: state.conflictId,
        },
        stage: 'squashed',
        recoverable: true,
      },
      state.conflictId,
    );
  }

  private async withConflictQueue<T>(conflictId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.conflictSaveQueues.get(conflictId);
    const run = (previous ? previous.catch(() => undefined) : Promise.resolve()).then(task);
    const tracked = run.catch(() => undefined);
    this.conflictSaveQueues.set(conflictId, tracked);
    void tracked.finally(() => {
      if (this.conflictSaveQueues.get(conflictId) === tracked) {
        this.conflictSaveQueues.delete(conflictId);
      }
    });
    return run;
  }

  private async requireConflictContext(
    ownerId: string,
    sessionId: string,
  ): Promise<{ session: Session; project: Project; state: WorktreeConflictState }> {
    const { session, project } = await this.findOwnedWithProject(ownerId, sessionId).catch(
      (error) => {
        if (error instanceof NotFoundException) {
          throw mergeErrorException({
            code: 'NOT_FOUND',
            message: 'Сессия или проект не найдены',
            stage: 'prepared',
            recoverable: false,
          });
        }
        throw error;
      },
    );
    const state = await this.mergeJobs
      .findConflictBySession(project.path, sessionId)
      .catch(() => null);
    if (!state) {
      throw mergeErrorException({
        code: 'NOT_FOUND',
        message: 'Активное разрешение конфликта не найдено',
        stage: 'prepared',
        recoverable: false,
      });
    }
    return { session, project, state };
  }

  /** Активное разрешение конфликта этой сессии (для экрана разрешения). */
  async getWorktreeConflict(
    ownerId: string,
    sessionId: string,
  ): Promise<WorktreeConflictSummary | null> {
    const { project } = await this.findOwnedWithProject(ownerId, sessionId).catch((error) => {
      if (error instanceof NotFoundException) {
        throw mergeErrorException({
          code: 'NOT_FOUND',
          message: 'Сессия или проект не найдены',
          stage: 'prepared',
          recoverable: false,
        });
      }
      throw error;
    });
    const state = await this.mergeJobs
      .findConflictBySession(project.path, sessionId)
      .catch(() => null);
    return state ? toConflictSummary(state) : null;
  }

  async getWorktreeConflictFile(
    ownerId: string,
    sessionId: string,
    filePath: string,
  ): Promise<WorktreeConflictFileDetails> {
    const normalized = String(filePath ?? '').trim();
    const { state } = await this.requireConflictContext(ownerId, sessionId);
    const file = state.files.find((item) => item.path === normalized);
    if (!file) {
      throw mergeErrorException({
        code: 'NOT_FOUND',
        message: `Файл не найден в разрешении конфликта: ${normalized || '(пусто)'}`,
        stage: 'prepared',
        recoverable: false,
      });
    }
    return toFileDetails(file);
  }

  private normalizeConflictFileInput(input: WorktreeConflictFileSaveInput): {
    path: string;
    content?: string;
    deleted?: boolean;
    resolved?: boolean;
    choice?: 'ours' | 'theirs' | 'delete';
  } {
    const normalizedPath = String(input?.path ?? '').trim();
    const rawChoice = input?.choice ?? input?.side ?? input?.take;
    const choice =
      rawChoice === 'ours' || rawChoice === 'theirs' || rawChoice === 'delete'
        ? rawChoice
        : undefined;
    const content = typeof input?.content === 'string' ? input.content : undefined;
    const deleted = typeof input?.deleted === 'boolean' ? input.deleted : undefined;
    const resolved = typeof input?.resolved === 'boolean' ? input.resolved : undefined;
    return { path: normalizedPath, content, deleted, resolved, choice };
  }

  async saveWorktreeConflictFile(
    ownerId: string,
    sessionId: string,
    input: WorktreeConflictFileSaveInput,
  ): Promise<WorktreeConflictFileDetails & { conflict: WorktreeConflictSummary }> {
    const { state } = await this.requireConflictContext(ownerId, sessionId);
    const normalized = this.normalizeConflictFileInput(input);
    if (!normalized.path) {
      throw mergeErrorException({
        code: 'NOT_FOUND',
        message: 'Не указан путь файла конфликта',
        stage: 'prepared',
        recoverable: false,
      });
    }
    const result = await this.withConflictQueue(state.conflictId, async () => {
      const fresh = await this.mergeJobs.readConflict(
        path.resolve(state.projectPath),
        state.conflictId,
      );
      if (!fresh) {
        throw mergeErrorException({
          code: 'NOT_FOUND',
          message: 'Активное разрешение конфликта не найдено',
          stage: 'prepared',
          recoverable: false,
        });
      }
      try {
        const store = this.mergeJobs.conflictStore();
        return await saveConflictFileState(store, fresh, normalized);
      } catch (error) {
        throw mergeErrorException({
          code: 'NOT_FOUND',
          message: error instanceof Error ? error.message : String(error),
          stage: 'prepared',
          recoverable: false,
        });
      }
    });
    return {
      ...toFileDetails(result.file),
      conflict: toConflictSummary(result.state),
    };
  }

  /**
   * Bulk-сохранение разрешений конфликта: применяет массив изменений файлов
   * за один запрос и одну сериализованную операцию очереди (валидация/ошибки
   * те же, что у одиночного `conflict/file`).
   */
  async saveWorktreeConflictFiles(
    ownerId: string,
    sessionId: string,
    inputs: WorktreeConflictFileSaveInput[],
  ): Promise<{ files: WorktreeConflictFileDetails[]; conflict: WorktreeConflictSummary }> {
    const { state } = await this.requireConflictContext(ownerId, sessionId);
    const list = (Array.isArray(inputs) ? inputs : []).map((item) =>
      this.normalizeConflictFileInput(item),
    );
    if (list.length === 0) {
      throw mergeErrorException({
        code: 'NOT_FOUND',
        message: 'Не переданы файлы конфликта для сохранения',
        stage: 'prepared',
        recoverable: false,
      });
    }
    const result = await this.withConflictQueue(state.conflictId, async () => {
      const fresh = await this.mergeJobs.readConflict(
        path.resolve(state.projectPath),
        state.conflictId,
      );
      if (!fresh) {
        throw mergeErrorException({
          code: 'NOT_FOUND',
          message: 'Активное разрешение конфликта не найдено',
          stage: 'prepared',
          recoverable: false,
        });
      }
      // Сначала проверяем весь список, чтобы ошибка в одном файле не
      // оставляла частично применённые изменения.
      for (const item of list) {
        if (!item.path) {
          throw mergeErrorException({
            code: 'NOT_FOUND',
            message: 'Не указан путь файла конфликта',
            stage: 'prepared',
            recoverable: false,
          });
        }
        const file = fresh.files.find((entry) => entry.path === item.path);
        if (!file) {
          throw mergeErrorException({
            code: 'NOT_FOUND',
            message: `Файл не найден в конфликте: ${item.path}`,
            stage: 'prepared',
            recoverable: false,
          });
        }
        if (file.autoMerged) {
          throw mergeErrorException({
            code: 'NOT_FOUND',
            message: `Файл не является конфликтным: ${item.path}`,
            stage: 'prepared',
            recoverable: false,
          });
        }
      }
      const store = this.mergeJobs.conflictStore();
      let current = fresh;
      const savedFiles: WorktreeConflictStoredFile[] = [];
      try {
        for (const item of list) {
          const saved = await saveConflictFileState(store, current, item);
          current = saved.state;
          savedFiles.push(saved.file);
        }
      } catch (error) {
        throw mergeErrorException({
          code: 'NOT_FOUND',
          message: error instanceof Error ? error.message : String(error),
          stage: 'prepared',
          recoverable: false,
        });
      }
      return { state: current, files: savedFiles };
    });
    return {
      files: result.files.map((file) => toFileDetails(file)),
      conflict: toConflictSummary(result.state),
    };
  }

  /** Отменяет разрешение конфликта: удаляет состояние и черновики, ветки не трогает. */
  async cancelWorktreeConflict(
    ownerId: string,
    sessionId: string,
  ): Promise<{ canceled: boolean; conflictId: string | null }> {
    const { project } = await this.findOwnedWithProject(ownerId, sessionId).catch((error) => {
      if (error instanceof NotFoundException) {
        throw mergeErrorException({
          code: 'NOT_FOUND',
          message: 'Сессия или проект не найдены',
          stage: 'prepared',
          recoverable: false,
        });
      }
      throw error;
    });
    const state = await this.mergeJobs
      .findConflictBySession(project.path, sessionId)
      .catch(() => null);
    if (state) {
      await this.mergeJobs.removeConflict(project.path, state.conflictId);
      return { canceled: true, conflictId: state.conflictId };
    }
    return { canceled: false, conflictId: null };
  }

  /** Завершает разрешение конфликта и вмерживает ветку squash-коммитом. */
  async completeWorktreeConflict(
    ownerId: string,
    sessionId: string,
  ): Promise<{
    session: Session;
    merge: WorktreeMergeResult;
    batch?: WorktreeMergeAllResult | null;
  }> {
    const { project } = await this.findOwnedWithProject(ownerId, sessionId).catch((error) => {
      if (error instanceof NotFoundException) {
        throw mergeErrorException({
          code: 'NOT_FOUND',
          message: 'Сессия или проект не найдены',
          stage: 'prepared',
          recoverable: false,
        });
      }
      throw error;
    });
    const recovered = await this.mergeJobs
      .recoverProjectJobs(project.path, { waitAlive: false })
      .catch((): WorktreeMergeJob[] => []);
    await this.applyRecoveredMergeJobs(project.path, recovered).catch(() => undefined);

    const freshSession = await this.sessions.findOne({ where: { id: sessionId, ownerId } });
    if (!freshSession) throw new NotFoundException('Сессия не найдена');
    if (freshSession.worktree?.mergedAt) {
      const staleConflict = await this.mergeJobs
        .findConflictBySession(project.path, sessionId)
        .catch(() => null);
      if (staleConflict) {
        await this.mergeJobs
          .removeConflict(project.path, staleConflict.conflictId)
          .catch(() => undefined);
      }
      const already = {
        session: freshSession,
        merge: this.alreadyMergedResult(freshSession.worktree.branch),
      };
      const batch = await this.continueBatchAfterConflict(
        ownerId,
        project.path,
        sessionId,
        already.merge,
      ).catch(() => null);
      return { ...already, ...(batch ? { batch } : {}) };
    }

    const state = await this.mergeJobs
      .findConflictBySession(project.path, sessionId)
      .catch(() => null);
    if (!state) {
      throw mergeErrorException({
        code: 'NOT_FOUND',
        message: 'Активное разрешение конфликта не найдено',
        stage: 'prepared',
        recoverable: false,
      });
    }
    const conflictFiles = state.files.filter((file) => !file.autoMerged);
    const unresolved = conflictFiles.filter((file) => file.status !== 'resolved');
    if (unresolved.length > 0) {
      throw mergeErrorException({
        code: 'CONFLICT_NOT_RESOLVED',
        message: `Не все конфликтные файлы разрешены: ${unresolved
          .map((file) => file.path)
          .slice(0, 5)
          .join(', ')}`,
        details: { files: unresolved.map((file) => file.path), conflictId: state.conflictId },
        stage: 'prepared',
        recoverable: true,
      });
    }

    const worktree: SessionWorktree = freshSession.worktree ?? {
      branch: state.branch,
      path: state.worktreePath ?? null,
      baseBranch: state.baseBranch,
      baseCommit: null,
      baseSnapshot: state.mergeBase ?? null,
      mergedCommit: null,
      taskId: null,
      createdAt: state.createdAt,
      mergedAt: null,
      missingAt: null,
    };

    let job: WorktreeMergeJob;
    try {
      job = await this.mergeJobs.startJob({
        sessionId,
        projectId: project.id,
        projectPath: project.path,
        worktree,
        commitMessage: state.commitMessage,
        mode: 'complete',
        conflictId: state.conflictId,
        expectedHead: state.expectedHead,
      });
    } catch (error) {
      if (error instanceof MergeJobError && error.code === 'MERGE_IN_PROGRESS') {
        const details = (error.details ?? {}) as {
          jobId?: string;
          sessionId?: string;
          branch?: string;
        };
        throw this.mergeInProgressError(
          details.jobId ?? error.jobId ?? null,
          details.sessionId ?? null,
          details.branch ?? state.branch,
          error.stage,
        );
      }
      if (error instanceof MergeJobError) {
        throw mergeErrorException(
          {
            code: error.code,
            message: error.message,
            details: error.details,
            stage: error.stage,
            recoverable: error.recoverable,
          },
          error.jobId,
        );
      }
      throw error;
    }
    const finished = await this.mergeJobs.waitForJob(project.path, job.jobId);
    const completed = await this.finalizeMergeJob(project.path, sessionId, finished);
    const batch = await this.continueBatchAfterConflict(
      ownerId,
      project.path,
      sessionId,
      completed.merge,
    ).catch(() => null);
    return { ...completed, ...(batch ? { batch } : {}) };
  }

  private alreadyMergedResult(branch: string, jobId?: string | null): WorktreeMergeResult {
    return {
      merged: true,
      branch,
      commitHash: null,
      committedChanges: false,
      alreadyMerged: true,
      ...(jobId ? { jobId } : {}),
    };
  }

  private mergeInProgressError(
    jobId: string | null,
    holderSessionId: string | null,
    branch: string | null,
    stage?: string,
  ): WorktreeMergeException {
    return mergeErrorException(
      {
        code: 'MERGE_IN_PROGRESS',
        message: `В проекте уже выполняется вмерживание ветки ${branch ?? 'worktree'} (job ${jobId ?? 'unknown'}). Дождитесь его завершения`,
        details: { jobId, sessionId: holderSessionId, branch },
        stage: stage ?? 'prepared',
        recoverable: true,
      },
      jobId,
    );
  }

  private async buildCommitMessage(
    project: Project,
    session: Session,
    worktree: SessionWorktree,
  ): Promise<string> {
    let template = WORKTREE_COMMIT_MESSAGE_TEMPLATE;
    try {
      const settings = await this.projectSettings.getEffective(project.path);
      template =
        settings.git?.worktreeCommitMessageTemplate?.trim() || WORKTREE_COMMIT_MESSAGE_TEMPLATE;
    } catch {
      // Ошибка чтения настроек не должна блокировать мерж — используем дефолтный шаблон.
    }
    return renderWorktreeCommitMessage(
      template,
      buildWorktreeCommitMessageVars(worktree, session, project.name),
    );
  }

  private async recoverAllWorktreeMerges(): Promise<void> {
    let projects: Project[];
    try {
      projects = await this.projects.find();
    } catch {
      return;
    }
    for (const project of projects) {
      await this.recoverProjectMerges(project.path).catch(() => undefined);
    }
  }

  private async recoverProjectMerges(projectPath: string): Promise<Session[]> {
    const recovered = await this.mergeJobs.recoverProjectJobs(projectPath, {
      waitAlive: true,
    });
    return this.applyRecoveredMergeJobs(projectPath, recovered);
  }

  /**
   * Применяет к БД результат восстановленных/завершённых job'ов: фиксирует
   * `mergedAt` до очистки worktree/ветки и делает best-effort cleanup.
   */
  private async applyRecoveredMergeJobs(
    projectPath: string,
    jobs: WorktreeMergeJob[],
  ): Promise<Session[]> {
    const changed: Session[] = [];
    for (const job of jobs) {
      if (!job.result?.merged) continue;
      const session = await this.sessions
        .findOne({ where: { id: job.sessionId } })
        .catch(() => null);
      if (!session?.worktree || session.worktree.mergedAt) continue;
      const original = session.worktree;
      const next: SessionWorktree = {
        ...original,
        path: null,
        mergedAt: new Date().toISOString(),
        missingAt: null,
        ...(job.result.commitHash ?? job.newCommit
          ? { mergedCommit: job.result.commitHash ?? job.newCommit }
          : {}),
      };
      try {
        await this.sessions.update({ id: session.id }, { worktree: next });
        session.worktree = next;
        changed.push(session);
        await this.worktrees.cleanup(projectPath, original, session.id).catch(() => undefined);
        if (job.conflictId) {
          await this.mergeJobs
            .removeConflict(projectPath, job.conflictId)
            .catch(() => undefined);
        } else {
          await this.mergeJobs
            .removeConflictsForSession(projectPath, job.sessionId)
            .catch(() => undefined);
        }
      } catch {
        // Не ломаем список сессий/старт приложения из-за сбоя БД.
      }
    }
    return changed;
  }

  private async finalizeMergeJob(
    projectPath: string,
    sessionId: string,
    job: WorktreeMergeJob,
  ): Promise<{ session: Session; merge: WorktreeMergeResult }> {
    const session = await this.sessions.findOne({ where: { id: sessionId } });
    if (!session) throw new NotFoundException('Сессия не найдена');

    if (job.result?.merged && session.worktree && !session.worktree.mergedAt) {
      const original = session.worktree;
      const next: SessionWorktree = {
        ...original,
        path: null,
        mergedAt: new Date().toISOString(),
        missingAt: null,
        ...(job.result.commitHash ?? job.newCommit
          ? { mergedCommit: job.result.commitHash ?? job.newCommit }
          : {}),
      };
      await this.sessions.update({ id: sessionId }, { worktree: next });
      session.worktree = next;
      await this.worktrees.cleanup(projectPath, original, sessionId).catch(() => undefined);
      if (job.conflictId) {
        await this.mergeJobs.removeConflict(projectPath, job.conflictId).catch(() => undefined);
      } else {
        await this.mergeJobs.removeConflictsForSession(projectPath, sessionId).catch(() => undefined);
      }
    }

    const errorBody = job.error;
    if (job.stage === 'failed' || errorBody) {
      const body: WorktreeMergeErrorBody = errorBody ?? {
        code: 'GIT_ERROR',
        message: `Не удалось вмержить ветку ${job.branch}`,
        stage: job.stage,
        recoverable: true,
        jobId: job.jobId,
      };
      throw new WorktreeMergeException(
        buildMergeErrorBody({ ...body, jobId: body.jobId ?? job.jobId }, job.jobId),
      );
    }
    if (!job.result) {
      throw mergeErrorException(
        {
          code: 'GIT_ERROR',
          message: `Не удалось вмержить ветку ${job.branch}: операция не завершена`,
          stage: job.stage,
          recoverable: true,
        },
        job.jobId,
      );
    }
    return {
      session,
      merge: { ...job.result, jobId: job.jobId },
    };
  }

  /**
   * Статус текущего/последнего merge-job'а сессии (для UI и CLI).
   */
  async mergeStatus(ownerId: string, sessionId: string): Promise<WorktreeMergeStatus> {
    const session = await this.findOwnedForMerge(ownerId, sessionId);
    const project = await this.projects
      .findOne({ where: { id: session.projectId, ownerId } })
      .catch(() => null);
    let job: WorktreeMergeJob | null = null;
    let conflictState: WorktreeConflictState | null = null;
    if (project) {
      const recovered = await this.mergeJobs
        .recoverProjectJobs(project.path, { waitAlive: false })
        .catch((): WorktreeMergeJob[] => []);
      await this.applyRecoveredMergeJobs(project.path, recovered).catch(() => undefined);
      job = await this.mergeJobs
        .getLatestJobForSession(project.path, sessionId)
        .catch(() => null);
      conflictState = await this.mergeJobs
        .findConflictBySession(project.path, sessionId)
        .catch(() => null);
    }
    const conflict = conflictState ? toConflictSummary(conflictState) : null;
    const conflictFields = {
      hasConflict: Boolean(conflict),
      conflictId: conflict?.conflictId ?? null,
      conflict,
    };
    if (!job) {
      return {
        jobId: null,
        sessionId,
        status: 'idle',
        active: false,
        stage: null,
        branch: session.worktree?.branch ?? null,
        result: null,
        error: null,
        recoverable: false,
        createdAt: null,
        updatedAt: null,
        ...conflictFields,
      };
    }
    const active = !isTerminalStage(job.stage);
    return {
      jobId: job.jobId,
      sessionId,
      status: active ? 'pending' : job.stage === 'done' ? 'done' : 'failed',
      active,
      stage: job.stage,
      branch: job.branch,
      result: job.result,
      error: job.error,
      recoverable: job.error?.recoverable ?? false,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      ...conflictFields,
    };
  }

  private async requireSessionWorktree(
    ownerId: string,
    sessionId: string,
  ): Promise<{ session: Session; project: Project; worktree: SessionWorktree }> {
    const { session, project } = await this.findOwnedWithProject(ownerId, sessionId);
    if (!session.worktree) {
      throw new WorktreeMergeException(
        buildMergeErrorBody({
          code: 'NOT_FOUND',
          message: 'У сессии нет отдельной ветки (worktree)',
          stage: 'prepared',
        }),
        400,
      );
    }
    return { session, project, worktree: session.worktree };
  }

  /** Предпросмотр вмерживания (dry-run): конфликты, будущий squash-коммит, коммиты ветки. */
  async worktreeMergePreview(
    ownerId: string,
    sessionId: string,
  ) {
    const { session, project, worktree } = await this.requireSessionWorktree(
      ownerId,
      sessionId,
    );
    const commitMessage = await this.buildCommitMessage(project, session, worktree);
    const existingConflict = await this.mergeJobs
      .findConflictBySession(project.path, sessionId)
      .catch(() => null);
    try {
      return await buildWorktreeMergePreview({
        projectPath: project.path,
        projectId: project.id,
        sessionId,
        worktree,
        commitMessage,
        existingConflictId: existingConflict?.conflictId ?? null,
      });
    } catch (error) {
      throw new WorktreeMergeException(
        buildMergeErrorBody({
          code: 'GIT_ERROR',
          message: error instanceof Error ? error.message : String(error),
          stage: 'prepared',
          recoverable: true,
        }),
        400,
      );
    }
  }

  /** Данные конфликтного файла для предпросмотра (без сохранения состояния конфликта). */
  async worktreeMergePreviewFile(
    ownerId: string,
    sessionId: string,
    filePath: string,
  ): Promise<WorktreeConflictFileDetails> {
    const { session, project, worktree } = await this.requireSessionWorktree(
      ownerId,
      sessionId,
    );
    const commitMessage = await this.buildCommitMessage(project, session, worktree);
    let details: WorktreeConflictFileDetails | null = null;
    try {
      details = await getWorktreeMergePreviewFileDetails(
        {
          projectPath: project.path,
          projectId: project.id,
          sessionId,
          worktree,
          commitMessage,
        },
        filePath,
      );
    } catch (error) {
      throw new WorktreeMergeException(
        buildMergeErrorBody({
          code: 'GIT_ERROR',
          message: error instanceof Error ? error.message : String(error),
          stage: 'prepared',
          recoverable: true,
        }),
        400,
      );
    }
    if (!details) {
      throw mergeErrorException({
        code: 'NOT_FOUND',
        message: `Файл не найден среди конфликтов слияния: ${filePath}`,
        stage: 'prepared',
        recoverable: false,
      });
    }
    return details;
  }

  /** Сводка git diff ветки worktree (изменения задачи от снимка/базы). */
  async worktreeDiff(ownerId: string, sessionId: string) {
    const { project, worktree } = await this.requireSessionWorktree(ownerId, sessionId);
    return getWorktreeDiffSummary(project.path, worktree);
  }

  async worktreeDiffFile(ownerId: string, sessionId: string, filePath: string) {
    const { project, worktree } = await this.requireSessionWorktree(ownerId, sessionId);
    try {
      return await getWorktreeFileDiff(project.path, worktree, filePath);
    } catch (error) {
      throw mergeErrorException({
        code: 'NOT_FOUND',
        message: error instanceof Error ? error.message : String(error),
        stage: 'prepared',
        recoverable: false,
      });
    }
  }

  async worktreeDiffContents(ownerId: string, sessionId: string, filePath: string) {
    const { project, worktree } = await this.requireSessionWorktree(ownerId, sessionId);
    try {
      return await getWorktreeFileDiffContents(project.path, worktree, filePath);
    } catch (error) {
      throw mergeErrorException({
        code: 'NOT_FOUND',
        message: error instanceof Error ? error.message : String(error),
        stage: 'prepared',
        recoverable: false,
      });
    }
  }

  /**
   * Мержит worktree по явному sessionId, имени ветки или текущему каталогу
   * (CLI harness-агента). Если каталог внутри worktree — сессия находится по
   * префиксу пути; ветка позволяет указать worktree из основного проекта.
   */
  async mergeWorktreeByLocation(
    ownerId: string,
    input: { sessionId?: string; cwd?: string; branch?: string },
  ): Promise<{ session: Session; merge: WorktreeMergeResult }> {
    const sessionId = input.sessionId?.trim();
    if (sessionId) {
      const session = await this.findOwnedForMerge(ownerId, sessionId);
      if (!session.worktree) {
        throw new WorktreeMergeException(
          buildMergeErrorBody({
            code: 'NOT_FOUND',
            message: 'У сессии нет отдельной ветки (worktree)',
            stage: 'prepared',
          }),
          400,
        );
      }
      return this.mergeWorktree(ownerId, session.id);
    }

    const branch = input.branch?.trim();
    const cwd = input.cwd?.trim();
    if (!branch && !cwd) {
      throw new WorktreeMergeException(
        buildMergeErrorBody({
          code: 'NOT_FOUND',
          message: 'Укажите сессию, ветку worktree или рабочий каталог worktree',
          stage: 'prepared',
        }),
        400,
      );
    }

    const sessions = await this.sessions.find({ where: { ownerId } });
    let match: Session | null = null;

    if (branch) {
      const matches = sessions.filter((session) => session.worktree?.branch === branch);
      if (matches.length === 0) {
        throw new WorktreeMergeException(
          buildMergeErrorBody({
            code: 'NOT_FOUND',
            message: `Сессия с веткой worktree не найдена: ${branch}`,
            stage: 'prepared',
          }),
          400,
        );
      }
      match = matches.find((session) => !session.worktree?.mergedAt) ?? matches[0];
    } else if (cwd) {
      const resolvedCwd = path.resolve(cwd);
      const candidates = sessions.filter((session) => {
        const worktree = session.worktree;
        if (!worktree?.path || worktree.mergedAt) return false;
        const worktreePath = path.resolve(worktree.path);
        return (
          resolvedCwd === worktreePath ||
          resolvedCwd.startsWith(`${worktreePath}${path.sep}`)
        );
      });
      if (candidates.length === 0) {
        throw new WorktreeMergeException(
          buildMergeErrorBody({
            code: 'NOT_FOUND',
            message: 'Текущий каталог не является worktree-каталогом активной сессии',
            stage: 'prepared',
          }),
          400,
        );
      }
      candidates.sort(
        (a, b) =>
          path.resolve(b.worktree?.path ?? '').length -
          path.resolve(a.worktree?.path ?? '').length,
      );
      match = candidates[0];
    }

    if (!match) {
      throw new WorktreeMergeException(
        buildMergeErrorBody({
          code: 'NOT_FOUND',
          message: 'Worktree-сессия не найдена',
          stage: 'prepared',
        }),
        400,
      );
    }
    return this.mergeWorktree(ownerId, match.id);
  }

  private async enqueueBatchOp<T>(projectPath: string, task: () => Promise<T>): Promise<T> {
    const key = path.resolve(projectPath);
    const previous = this.batchQueues.get(key);
    const run = (previous ? previous.catch(() => undefined) : Promise.resolve()).then(task);
    const tracked = run.catch(() => undefined);
    this.batchQueues.set(key, tracked);
    void tracked.finally(() => {
      if (this.batchQueues.get(key) === tracked) {
        this.batchQueues.delete(key);
      }
    });
    return run;
  }

  private isActiveWorktreeSession(session: Session): boolean {
    const worktree = session.worktree;
    return Boolean(worktree && !worktree.mergedAt && !worktree.missingAt);
  }

  private sessionCreatedTime(session: Session): number {
    const value = session.createdAt as unknown;
    const time = value instanceof Date ? value.getTime() : Date.parse(String(value ?? ''));
    return Number.isFinite(time) ? time : 0;
  }

  /**
   * Список активных (не вмерженных и не потерянных) worktree-сессий проекта с
   * предварительной оценкой изменений/конфликтов (dry-run merge-preview).
   */
  async pendingWorktreeMerges(
    ownerId: string,
    projectId?: string,
  ): Promise<WorktreePendingMergeItem[]> {
    const normalizedProjectId = projectId?.trim() || undefined;
    const sessions = await this.sessions.find({
      where: normalizedProjectId ? { ownerId, projectId: normalizedProjectId } : { ownerId },
    });
    const projectCache = new Map<string, Project | null>();
    const resolveProject = async (id: string): Promise<Project | null> => {
      if (projectCache.has(id)) return projectCache.get(id) ?? null;
      const project = await this.projects.findOne({ where: { id } }).catch(() => null);
      projectCache.set(id, project ?? null);
      return project ?? null;
    };
    const items: WorktreePendingMergeItem[] = [];
    for (const session of sessions) {
      const worktree = session.worktree;
      if (!worktree || worktree.mergedAt || worktree.missingAt) continue;
      const createdTime = this.sessionCreatedTime(session);
      const item: WorktreePendingMergeItem = {
        sessionId: session.id,
        title: session.title ?? '',
        branch: worktree.branch,
        baseBranch: worktree.baseBranch ?? null,
        taskId: worktree.taskId ?? null,
        createdAt:
          createdTime > 0
            ? new Date(createdTime).toISOString()
            : worktree.createdAt || new Date(0).toISOString(),
        hasChanges: null,
        hasConflicts: null,
        conflicts: [],
      };
      try {
        const project = await resolveProject(session.projectId);
        if (!project) {
          item.previewError = 'Проект сессии не найден';
        } else {
          const commitMessage = await this.buildCommitMessage(project, session, worktree);
          const existingConflict = await this.mergeJobs
            .findConflictBySession(project.path, session.id)
            .catch(() => null);
          const preview = await buildWorktreeMergePreview({
            projectPath: project.path,
            projectId: project.id,
            sessionId: session.id,
            worktree,
            commitMessage,
            existingConflictId: existingConflict?.conflictId ?? null,
          });
          item.hasChanges = preview.hasChanges;
          item.hasConflicts = preview.hasConflicts;
          item.conflicts = preview.conflicts;
          item.branchConflicts = preview.branchConflicts;
          item.workingCopyConflicts = preview.workingCopyConflicts;
          item.existingConflictId = preview.existingConflictId;
        }
      } catch (error) {
        item.previewError = error instanceof Error ? error.message : String(error);
      }
      items.push(item);
    }
    items.sort((a, b) => {
      const diff = Date.parse(a.createdAt) - Date.parse(b.createdAt);
      return Number.isFinite(diff) && diff !== 0 ? diff : a.sessionId.localeCompare(b.sessionId);
    });
    return items;
  }

  private async resolveMergeAllProject(
    ownerId: string,
    input: WorktreeMergeAllInput,
  ): Promise<Project | null> {
    const projectId = input.projectId?.trim();
    if (projectId) {
      const project = await this.projects
        .findOne({ where: { id: projectId, ownerId } })
        .catch(() => null);
      if (!project) {
        throw mergeErrorException({
          code: 'NOT_FOUND',
          message: 'Проект не найден',
          stage: 'prepared',
          recoverable: false,
        });
      }
      return project;
    }
    const sessionIds = (input.sessionIds ?? [])
      .map((id) => String(id ?? '').trim())
      .filter(Boolean);
    for (const sessionId of sessionIds) {
      const session = await this.sessions
        .findOne({ where: { id: sessionId, ownerId } })
        .catch(() => null);
      if (session) {
        const project = await this.projects
          .findOne({ where: { id: session.projectId, ownerId } })
          .catch(() => null);
        if (project) return project;
      }
    }
    const cwd = input.cwd?.trim();
    if (cwd) {
      const resolved = path.resolve(cwd);
      const ownerSessions = await this.sessions
        .find({ where: { ownerId } })
        .catch((): Session[] => []);
      const sessionMatch = ownerSessions.find((session) => {
        const worktree = session.worktree;
        if (!worktree?.path) return false;
        const worktreePath = path.resolve(worktree.path);
        return (
          resolved === worktreePath || resolved.startsWith(`${worktreePath}${path.sep}`)
        );
      });
      if (sessionMatch) {
        const project = await this.projects
          .findOne({ where: { id: sessionMatch.projectId, ownerId } })
          .catch(() => null);
        if (project) return project;
      }
      const projects = await this.projects
        .find({ where: { ownerId } })
        .catch((): Project[] => []);
      const projectMatches = projects
        .filter((project) => {
          if (!project.path) return false;
          const projectPath = path.resolve(project.path);
          return resolved === projectPath || resolved.startsWith(`${projectPath}${path.sep}`);
        })
        .sort((a, b) => path.resolve(b.path).length - path.resolve(a.path).length);
      if (projectMatches.length > 0) return projectMatches[0];
    }
    throw mergeErrorException({
      code: 'NOT_FOUND',
      message: 'Не удалось определить проект для пакетного мержа (укажите projectId, sessionIds или cwd)',
      stage: 'prepared',
      recoverable: false,
    });
  }

  private async findBatchForOwner(
    ownerId: string,
    batchId: string,
    projectId?: string,
  ): Promise<{ project: Project; batch: WorktreeMergeBatch } | null> {
    let projects: Project[];
    const normalizedProjectId = projectId?.trim();
    if (normalizedProjectId) {
      const project = await this.projects
        .findOne({ where: { id: normalizedProjectId, ownerId } })
        .catch(() => null);
      projects = project ? [project] : [];
    } else {
      projects = await this.projects
        .find({ where: { ownerId } })
        .catch((): Project[] => []);
    }
    for (const project of projects) {
      const batch = await this.mergeJobs.readBatch(project.path, batchId).catch(() => null);
      if (batch && batch.ownerId === ownerId) {
        return { project, batch };
      }
    }
    return null;
  }

  private makeBatchEntry(session: Session): WorktreeMergeBatchEntry {
    const worktree = session.worktree;
    return {
      sessionId: session.id,
      title: session.title ?? '',
      branch: worktree?.branch ?? null,
      baseBranch: worktree?.baseBranch ?? null,
      taskId: worktree?.taskId ?? null,
      status: 'pending',
      updatedAt: new Date().toISOString(),
    };
  }

  /**
   * Пакетный мерж активных worktree-сессий проекта: создаёт batch-job
   * (`<DATA_DIR>/merge-batches/<projectKey>/<batchId>.json`) и последовательно
   * прогоняет существующий merge по каждой сессии. `batchId`/`resume`
   * продолжают сохранённый batch (идемпотентно, без дублей мержей).
   */
  async mergeAllWorktrees(
    ownerId: string,
    input: WorktreeMergeAllInput,
  ): Promise<WorktreeMergeAllResult> {
    let batchIdInput = input.batchId?.trim();
    let resumeTarget: { project: Project; batch: WorktreeMergeBatch } | null = null;
    if (!batchIdInput && input.resume === true) {
      const resumeProject = await this.resolveMergeAllProject(ownerId, input);
      const batches = resumeProject
        ? await this.mergeJobs
            .listBatches(resumeProject.path)
            .catch((): WorktreeMergeBatch[] => [])
        : [];
      const latest = batches
        .filter((batch) => batch.ownerId === ownerId && batch.status !== 'completed')
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
      if (!resumeProject || !latest) {
        throw mergeErrorException({
          code: 'NOT_FOUND',
          message: 'Незавершённый batch мержа не найден',
          stage: 'prepared',
          recoverable: false,
        });
      }
      batchIdInput = latest.batchId;
      resumeTarget = { project: resumeProject, batch: latest };
    }
    if (batchIdInput) {
      const found =
        resumeTarget ?? (await this.findBatchForOwner(ownerId, batchIdInput, input.projectId));
      if (!found) {
        throw mergeErrorException({
          code: 'NOT_FOUND',
          message: `Batch мержа не найден: ${batchIdInput}`,
          stage: 'prepared',
          recoverable: false,
        });
      }
      const projectPath = path.resolve(found.project.path);
      const batchId = batchIdInput;
      return this.enqueueBatchOp(projectPath, async () => {
        const fresh = await this.mergeJobs.readBatch(projectPath, batchId);
        if (!fresh || fresh.ownerId !== ownerId) {
          throw mergeErrorException({
            code: 'NOT_FOUND',
            message: `Batch мержа не найден: ${batchId}`,
            stage: 'prepared',
            recoverable: false,
          });
        }
        if (fresh.status === 'completed') {
          return this.buildBatchResult(fresh, []);
        }
        return this.processBatch(fresh, []);
      });
    }

    const project = await this.resolveMergeAllProject(ownerId, input);
    if (!project) {
      throw mergeErrorException({
        code: 'NOT_FOUND',
        message: 'Проект для пакетного мержа не найден',
        stage: 'prepared',
        recoverable: false,
      });
    }

    const allSessions = await this.sessions.find({
      where: { ownerId, projectId: project.id },
    });
    const byId = new Map(allSessions.map((session) => [session.id, session]));
    const requestedIds = (input.sessionIds ?? [])
      .map((id) => String(id ?? '').trim())
      .filter(Boolean);
    const targetSessions: Session[] = [];
    const unknownIds: string[] = [];
    if (requestedIds.length > 0) {
      const seen = new Set<string>();
      for (const id of requestedIds) {
        if (seen.has(id)) continue;
        seen.add(id);
        const session = byId.get(id);
        if (session) targetSessions.push(session);
        else unknownIds.push(id);
      }
    } else {
      for (const session of allSessions) {
        if (this.isActiveWorktreeSession(session)) targetSessions.push(session);
      }
    }
    targetSessions.sort((a, b) => {
      const diff = this.sessionCreatedTime(a) - this.sessionCreatedTime(b);
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });

    const entries: WorktreeMergeBatchEntry[] = targetSessions.map((session) =>
      this.makeBatchEntry(session),
    );
    for (const id of unknownIds) {
      entries.push({
        sessionId: id,
        title: '',
        branch: null,
        baseBranch: null,
        taskId: null,
        status: 'pending',
        updatedAt: new Date().toISOString(),
      });
    }

    const now = new Date().toISOString();
    const batch: WorktreeMergeBatch = {
      batchId: `batch-${Date.now()}-${randomUUID().slice(0, 8)}`,
      ownerId,
      projectId: project.id,
      projectPath: path.resolve(project.path),
      createdAt: now,
      updatedAt: now,
      status: 'running',
      failFast: input.failFast === true,
      entries,
      blocked: null,
    };
    await this.mergeJobs.writeBatch(batch);
    return this.enqueueBatchOp(project.path, async () => {
      const fresh = await this.mergeJobs.readBatch(project.path, batch.batchId);
      if (!fresh) {
        throw mergeErrorException({
          code: 'NOT_FOUND',
          message: `Batch мержа не найден: ${batch.batchId}`,
          stage: 'prepared',
          recoverable: false,
        });
      }
      return this.processBatch(fresh, []);
    });
  }

  private notifyWorktreeMergeChanges(
    ownerId: string,
    projectId: string,
    changed: WorktreeMergeSessionChange[],
  ): void {
    if (changed.length === 0 || !this.worktreeMergeNotifier) return;
    try {
      this.worktreeMergeNotifier(ownerId, projectId, changed);
    } catch {
      // рассылка не должна ломать batch
    }
  }

  private async reconcileAfterBatch(
    batch: WorktreeMergeBatch,
    changed: Map<string, WorktreeMergeSessionChange>,
  ): Promise<void> {
    try {
      const sessions = await this.sessions.find({
        where: { ownerId: batch.ownerId, projectId: batch.projectId },
      });
      const reconciled = await this.reconcileWorktrees(sessions);
      for (const session of reconciled) {
        changed.set(session.id, {
          sessionId: session.id,
          worktree: session.worktree ? { ...session.worktree } : null,
        });
      }
    } catch {
      // сверка не должна ломать итог batch
    }
  }

  private buildBatchResult(
    batch: WorktreeMergeBatch,
    changed: WorktreeMergeSessionChange[],
  ): WorktreeMergeAllResult {
    const merged = batch.entries
      .filter((entry) => entry.status === 'merged')
      .map((entry) => ({
        sessionId: entry.sessionId,
        title: entry.title,
        branch: entry.branch,
        commitHash: entry.commitHash ?? null,
        committedChanges: Boolean(entry.committedChanges),
        alreadyMerged: Boolean(entry.alreadyMerged),
        ...(entry.jobId ? { jobId: entry.jobId } : {}),
      }));
    const skipped = batch.entries
      .filter((entry) => entry.status === 'skipped')
      .map((entry) => ({
        sessionId: entry.sessionId,
        title: entry.title,
        branch: entry.branch,
        code: entry.code ?? 'GIT_ERROR',
        message: entry.message ?? '',
      }));
    const blocked = batch.blocked ?? null;
    const blockedEntry = blocked
      ? batch.entries.find((entry) => entry.sessionId === blocked.sessionId)
      : null;
    const conflict = blocked
      ? { ...blocked, code: 'CONFLICT', message: blockedEntry?.message ?? null }
      : null;
    const remaining = batch.entries.filter(
      (entry) => entry.status === 'pending' || entry.status === 'blocked',
    ).length;
    return {
      batchId: batch.batchId,
      projectId: batch.projectId,
      status: batch.status === 'running' ? 'completed' : batch.status,
      merged,
      skipped,
      conflict,
      blocked,
      conflictId: blocked?.conflictId ?? null,
      remaining,
      sessions: batch.entries.map((entry) => ({
        ...entry,
        ...(entry.conflicts ? { conflicts: [...entry.conflicts] } : {}),
      })),
      changed,
    };
  }

  private async processBatch(
    batch: WorktreeMergeBatch,
    initialChanged: WorktreeMergeSessionChange[],
  ): Promise<WorktreeMergeAllResult> {
    const changed = new Map<string, WorktreeMergeSessionChange>();
    for (const item of initialChanged) changed.set(item.sessionId, item);
    const touch = () => {
      batch.updatedAt = new Date().toISOString();
    };
    const save = async () => {
      touch();
      await this.mergeJobs.writeBatch(batch);
    };
    const finish = async (): Promise<WorktreeMergeAllResult> => {
      await save();
      await this.reconcileAfterBatch(batch, changed);
      const list = [...changed.values()];
      this.notifyWorktreeMergeChanges(batch.ownerId, batch.projectId, list);
      return this.buildBatchResult(batch, list);
    };

    batch.status = 'running';
    batch.blocked = null;
    await save();

    for (const entry of batch.entries) {
      if (entry.status === 'merged' || entry.status === 'skipped') continue;
      if (entry.status === 'blocked') {
        entry.status = 'pending';
        entry.code = null;
        entry.message = null;
        entry.conflictId = null;
        delete entry.conflicts;
      }
      entry.updatedAt = new Date().toISOString();
      let session: Session | null = null;
      try {
        session = await this.sessions.findOne({
          where: { id: entry.sessionId, ownerId: batch.ownerId },
        });
      } catch {
        session = null;
      }
      if (!session) {
        entry.status = 'skipped';
        entry.code = 'NOT_FOUND';
        entry.message = 'Сессия не найдена';
        entry.updatedAt = new Date().toISOString();
        await save();
        if (batch.failFast) {
          batch.status = 'failed';
          return finish();
        }
        continue;
      }
      entry.title = session.title?.trim() || entry.title || session.id;
      const worktree = session.worktree;
      if (!worktree) {
        entry.status = 'skipped';
        entry.code = 'NOT_FOUND';
        entry.message = 'У сессии нет отдельной ветки (worktree)';
        entry.updatedAt = new Date().toISOString();
        await save();
        if (batch.failFast) {
          batch.status = 'failed';
          return finish();
        }
        continue;
      }
      entry.branch = worktree.branch;
      entry.baseBranch = worktree.baseBranch ?? null;
      entry.taskId = worktree.taskId ?? null;
      if (worktree.mergedAt) {
        entry.status = 'merged';
        entry.alreadyMerged = true;
        entry.committedChanges = false;
        entry.commitHash = worktree.mergedCommit ?? null;
        entry.code = null;
        entry.message = null;
        entry.updatedAt = new Date().toISOString();
        changed.set(session.id, {
          sessionId: session.id,
          worktree: { ...worktree },
        });
        await save();
        continue;
      }
      if (worktree.missingAt) {
        entry.status = 'skipped';
        entry.code = 'NOT_FOUND';
        entry.message = 'Ветка worktree потеряна';
        entry.updatedAt = new Date().toISOString();
        await save();
        if (batch.failFast) {
          batch.status = 'failed';
          return finish();
        }
        continue;
      }

      try {
        const result = await this.mergeWorktree(batch.ownerId, entry.sessionId);
        entry.status = 'merged';
        entry.code = null;
        entry.message = null;
        entry.conflictId = null;
        delete entry.conflicts;
        entry.commitHash = result.merge.commitHash ?? null;
        entry.committedChanges = Boolean(result.merge.committedChanges);
        entry.alreadyMerged = Boolean(result.merge.alreadyMerged);
        entry.jobId = result.merge.jobId ?? null;
        entry.updatedAt = new Date().toISOString();
        changed.set(result.session.id, {
          sessionId: result.session.id,
          worktree: result.session.worktree ? { ...result.session.worktree } : null,
        });
        await save();
        continue;
      } catch (error) {
        if (error instanceof WorktreeMergeException) {
          const body = error.body;
          if (body.code === 'CONFLICT') {
            const details = (body.details ?? {}) as {
              conflictId?: string;
              conflicts?: unknown;
            };
            const conflictId =
              typeof details.conflictId === 'string'
                ? details.conflictId
                : (body.jobId ?? null);
            const conflicts = Array.isArray(details.conflicts)
              ? details.conflicts.filter((item): item is string => typeof item === 'string')
              : [];
            entry.status = 'blocked';
            entry.code = 'CONFLICT';
            entry.message = body.message;
            entry.conflictId = conflictId;
            entry.conflicts = conflicts;
            entry.updatedAt = new Date().toISOString();
            const blocked: WorktreeMergeBatchBlocked = {
              sessionId: entry.sessionId,
              conflictId,
              conflicts,
              details: body.details,
            };
            batch.status = 'blocked';
            batch.blocked = blocked;
            return finish();
          }
          entry.status = 'skipped';
          entry.code = body.code;
          entry.message = body.message;
          entry.updatedAt = new Date().toISOString();
        } else {
          entry.status = 'skipped';
          entry.code = 'GIT_ERROR';
          entry.message = error instanceof Error ? error.message : String(error);
          entry.updatedAt = new Date().toISOString();
        }
        await save();
        if (batch.failFast) {
          batch.status = 'failed';
          return finish();
        }
      }
    }
    batch.status = 'completed';
    batch.blocked = null;
    return finish();
  }

  /**
   * Автопродолжение batch после `conflict/complete`: помечает заблокировавшую
   * сессию вмерженной и запускает оставшиеся сессии batch.
   */
  private async continueBatchAfterConflict(
    ownerId: string,
    projectPath: string,
    sessionId: string,
    merge: WorktreeMergeResult,
  ): Promise<WorktreeMergeAllResult | null> {
    const batches: WorktreeMergeBatch[] = await this.mergeJobs
      .listBatches(projectPath)
      .catch((): WorktreeMergeBatch[] => []);
    const pending = batches
      .filter(
        (batch) =>
          batch.ownerId === ownerId &&
          batch.status === 'blocked' &&
          batch.blocked?.sessionId === sessionId,
      )
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const target = pending[0];
    if (!target) return null;
    return this.enqueueBatchOp(projectPath, async () => {
      const fresh = await this.mergeJobs.readBatch(projectPath, target.batchId);
      if (!fresh || fresh.ownerId !== ownerId) return null;
      if (fresh.status === 'completed') return this.buildBatchResult(fresh, []);
      if (fresh.status !== 'blocked' || fresh.blocked?.sessionId !== sessionId) {
        return null;
      }
      const entry = fresh.entries.find((item) => item.sessionId === sessionId);
      if (entry) {
        entry.status = 'merged';
        entry.code = null;
        entry.message = null;
        entry.conflictId = null;
        delete entry.conflicts;
        entry.commitHash = merge.commitHash ?? null;
        entry.committedChanges = Boolean(merge.committedChanges);
        entry.alreadyMerged = Boolean(merge.alreadyMerged);
        entry.jobId = merge.jobId ?? null;
        entry.updatedAt = new Date().toISOString();
      }
      fresh.blocked = null;
      fresh.status = 'running';
      fresh.updatedAt = new Date().toISOString();
      await this.mergeJobs.writeBatch(fresh);
      return this.processBatch(fresh, []);
    });
  }

  /**
   * Восстановление batch-мержей после рестарта API: незавершённые (`running`)
   * продолжаются с места паузы, а заблокированные — если конфликт уже
   * разрешён/вмержен или отменён.
   */
  private async recoverWorktreeMergeBatches(): Promise<void> {
    let projects: Project[];
    try {
      projects = await this.projects.find();
    } catch {
      return;
    }
    for (const project of projects) {
      let batches: WorktreeMergeBatch[];
      try {
        batches = await this.mergeJobs.listBatches(project.path);
      } catch {
        continue;
      }
      for (const batch of batches) {
        try {
          if (!batch.ownerId) continue;
          if (batch.status === 'running') {
            void this.enqueueBatchOp(project.path, async () => {
              const fresh = await this.mergeJobs.readBatch(project.path, batch.batchId);
              if (!fresh || fresh.status !== 'running') return;
              await this.processBatch(fresh, []);
            }).catch(() => undefined);
            continue;
          }
          if (batch.status !== 'blocked' || !batch.blocked) continue;
          const session = await this.sessions
            .findOne({ where: { id: batch.blocked.sessionId } })
            .catch(() => null);
          if (!session) continue;
          const merged = Boolean(session.worktree?.mergedAt);
          if (merged) {
            const merge: WorktreeMergeResult = {
              merged: true,
              branch: session.worktree?.branch ?? '',
              commitHash: session.worktree?.mergedCommit ?? null,
              committedChanges: false,
              alreadyMerged: true,
            };
            void this.continueBatchAfterConflict(
              batch.ownerId,
              project.path,
              batch.blocked.sessionId,
              merge,
            ).catch(() => undefined);
            continue;
          }
          const conflict = await this.mergeJobs
            .findConflictBySession(project.path, batch.blocked.sessionId)
            .catch(() => null);
          if (!conflict && session.worktree && !session.worktree.missingAt) {
            void this.enqueueBatchOp(project.path, async () => {
              const fresh = await this.mergeJobs.readBatch(project.path, batch.batchId);
              if (!fresh || fresh.status !== 'blocked') return;
              await this.processBatch(fresh, []);
            }).catch(() => undefined);
          }
        } catch {
          // восстановление одного batch не должно ломать остальные
        }
      }
    }
  }

  /**
   * Сверяет активные worktree из списка сессий с реальным состоянием git:
   * дозавершает прерванные merge-job'ы, помечает вмержённые (ветка уже в
   * основной) и потерянные (ветки нет). Возвращает изменённые сессии, чтобы
   * контроллер разослал `session:updated`.
   */
  async reconcileWorktrees(sessions: Session[]): Promise<Session[]> {
    const changedById = new Map<string, Session>();
    const projectPaths = new Map<string, string | null>();
    const resolveProjectPath = async (projectId: string): Promise<string | null> => {
      if (projectPaths.has(projectId)) return projectPaths.get(projectId) ?? null;
      const project = await this.projects
        .findOne({ where: { id: projectId } })
        .catch(() => null);
      const projectPath = project?.path ?? null;
      projectPaths.set(projectId, projectPath);
      return projectPath;
    };

    // Сначала восстанавливаем незавершённые job'ы и применяем их результат к БД.
    for (const session of sessions) {
      if (!session.worktree || session.worktree.mergedAt || session.worktree.missingAt) {
        continue;
      }
      const projectPath = await resolveProjectPath(session.projectId);
      if (!projectPath) continue;
      try {
        const recovered = await this.mergeJobs.recoverProjectJobs(projectPath, {
          waitAlive: true,
        });
        const applied = await this.applyRecoveredMergeJobs(projectPath, recovered);
        for (const changedSession of applied) {
          const target = sessions.find((item) => item.id === changedSession.id);
          if (target) {
            target.worktree = changedSession.worktree;
            changedById.set(target.id, target);
          } else {
            changedById.set(changedSession.id, changedSession);
          }
        }
      } catch {
        // Сверка не должна ломать список сессий.
      }
    }

    const active = sessions.filter(
      (session) =>
        session.worktree && !session.worktree.mergedAt && !session.worktree.missingAt,
    );
    for (const session of active) {
      const worktree = session.worktree;
      if (!worktree) continue;
      const projectPath = await resolveProjectPath(session.projectId);
      if (!projectPath) continue;

      let inspection;
      try {
        inspection = await this.worktrees.inspect(worktree, projectPath);
      } catch {
        continue;
      }

      let next: SessionWorktree | null = null;
      if (inspection.mergedIntoBase) {
        // Не трогаем активный прогон: очистка удалила бы каталог под работающим
        // harness. Сверка повторится после завершения прогона.
        const activeRun = await this.findActiveRunBySession(session.id).catch(() => null);
        if (activeRun) continue;
        next = {
          ...worktree,
          path: null,
          mergedAt: new Date().toISOString(),
          missingAt: null,
        };
      } else if (!inspection.branchExists) {
        next = {
          ...worktree,
          path: null,
          missingAt: new Date().toISOString(),
        };
      }
      if (!next) continue;

      try {
        await this.sessions.update({ id: session.id }, { worktree: next });
        session.worktree = next;
        changedById.set(session.id, session);
        if (next.mergedAt) {
          await this.worktrees.cleanup(projectPath, worktree, session.id).catch(
            () => undefined,
          );
        }
        if (next.mergedAt || next.missingAt) {
          await this.mergeJobs
            .removeConflictsForSession(projectPath, session.id)
            .catch(() => undefined);
          if (next.missingAt) {
            await removeSnapshotRef(projectPath, session.id).catch(() => undefined);
          }
        }
      } catch {
        // Сверка не должна ломать список сессий — оставляем запись как была.
      }
    }
    return [...changedById.values()];
  }

  async findOwned(ownerId: string, id: string) {
    const session = await this.sessions.findOne({ where: { id, ownerId } });
    if (!session) throw new NotFoundException('Сессия не найдена');
    return session;
  }

  findById(id: string) {
    return this.sessions.findOne({ where: { id } });
  }

  findMessageById(id: string) {
    return this.messages.findOne({ where: { id } });
  }

  /** Сессия и её проект без проверки владельца (для внутреннего восстановления прогонов). */
  async findSessionContext(sessionId: string) {
    const session = await this.sessions.findOne({ where: { id: sessionId } });
    if (!session) return null;
    const project = await this.projects.findOne({ where: { id: session.projectId } });
    return { session, project };
  }

  async updateMessage(
    id: string,
    patch: {
      content?: string;
      actions?: OpencodeAction[] | null;
      meta?: MessageMeta | null;
    },
  ) {
    const update: QueryDeepPartialEntity<Message> = {};
    if (patch.content !== undefined) update.content = stripNullChars(patch.content);
    if (patch.actions !== undefined) {
      // В OpencodeAction есть поле `input?: unknown`, из-за которого массив
      // действий не совпадает с рекурсивным QueryDeepPartialEntity<Message>
      // (JSONB пишется целиком), поэтому приводим тип явно.
      update.actions = (patch.actions?.length
        ? sanitizeForStorage(patch.actions)
        : null) as QueryDeepPartialEntity<Message>['actions'];
    }
    if (patch.meta !== undefined) {
      update.meta = (patch.meta
        ? sanitizeForStorage(patch.meta)
        : null) as QueryDeepPartialEntity<Message>['meta'];
    }
    if (Object.keys(update).length > 0) {
      await this.messages.update({ id }, update);
    }
    return this.messages.findOne({ where: { id } });
  }

  /**
   * Идемпотентно сохраняет итоговый ответ ассистента: создаёт сообщение с
   * заранее выделенным id или обновляет уже существующее (например, после
   * повторного восстановления прогона).
   */
  async upsertAssistantMessage(
    sessionId: string,
    assistantMessageId: string,
    content: string,
    extra?: { actions?: OpencodeAction[] | null; meta?: MessageMeta | null },
  ) {
    const existing = await this.findMessageById(assistantMessageId);
    if (existing) {
      return this.updateMessage(assistantMessageId, {
        content,
        actions: extra?.actions ?? null,
        meta: extra?.meta ?? null,
      });
    }
    return this.addMessage(sessionId, MessageRole.ASSISTANT, content, {
      id: assistantMessageId,
      actions: extra?.actions ?? null,
      meta: extra?.meta ?? null,
    });
  }

  /**
   * Сессия вместе с проектом (для запуска OpenCode в директории проекта).
   * Проект загружаем отдельным запросом по `session.projectId`, не полагаясь
   * на relation-загрузку: в сущностях связь и колонка с явным именем могут
   * расходиться, и relation `project` оказывается пустой.
   */
  async findOwnedWithProject(ownerId: string, id: string) {
    const session = await this.findOwned(ownerId, id);
    const project = await this.projects.findOne({
      where: { id: session.projectId, ownerId },
    });
    if (!project) throw new NotFoundException('Проект сессии не найден');
    return { session, project };
  }

  async create(ownerId: string, dto: CreateSessionDto) {
    const project = await this.projects.findOne({ where: { id: dto.projectId, ownerId } });
    if (!project) throw new NotFoundException('Проект не найден');

    const user = await this.users.findOne({ where: { id: ownerId } });
    const session = this.sessions.create({
      ownerId,
      projectId: project.id,
      title: dto.title?.trim() || 'Новая сессия',
      // Новые сессии наследуют текущее состояние тумблера и пресета harness у пользователя.
      harnessEnabled: user?.harnessEnabled ?? true,
      harnessPresetId: this.harnessPresets.resolvePresetId(user?.harnessPresetId),
    });
    return this.sessions.save(session);
  }

  async update(ownerId: string, id: string, dto: UpdateSessionDto) {
    const session = await this.findOwned(ownerId, id);

    if (dto.title !== undefined) session.title = stripNullChars(dto.title).trim();
    if (dto.harnessEnabled !== undefined) {
      session.harnessEnabled = dto.harnessEnabled;
      // Запоминаем выбор пользователя, чтобы новые сессии открывались с тем же harness.
      await this.users.update({ id: ownerId }, { harnessEnabled: dto.harnessEnabled });
    }
    if (dto.safeMode !== undefined) {
      session.safeMode = dto.safeMode;
    }
    if (dto.roMode !== undefined) {
      session.roMode = dto.roMode;
    }
    if (dto.harnessPresetId !== undefined) {
      const presetId =
        dto.harnessPresetId === null
          ? null
          : this.harnessPresets.requirePresetId(dto.harnessPresetId);
      session.harnessPresetId = presetId;
      await this.users.update({ id: ownerId }, { harnessPresetId: presetId });
    }
    if (dto.unread !== undefined) {
      session.unread = dto.unread;
    }

    return this.sessions.save(session);
  }

  async remove(ownerId: string, id: string) {
    // Сериализуем удаление с идущими операциями worktree этой сессии: иначе
    // можно удалить запись, пока ветка ещё создаётся/отменяется.
    return this.enqueueWorktreeOp(id, () => this.performRemove(ownerId, id));
  }

  private async waitForActiveRunToFinish(sessionId: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const activeRun = await this.findActiveRunBySession(sessionId).catch(() => null);
      if (!activeRun) return true;
      if (Date.now() >= deadline) return false;
      await sleep(Math.min(DELETE_ACTIVE_RUN_POLL_MS, Math.max(0, deadline - Date.now())));
    }
  }

  private async performRemove(ownerId: string, id: string): Promise<{ ok: true }> {
    const session = await this.findOwned(ownerId, id);
    const project = await this.projects
      .findOne({ where: { id: session.projectId } })
      .catch(() => null);
    const projectPath = project?.path ?? null;

    // Не удаляем worktree под активным мержем или разрешением конфликта.
    if (projectPath) {
      let conflict: Awaited<
        ReturnType<WorktreeMergeJobsService['findConflictBySession']>
      > | null = null;
      try {
        conflict = (await this.mergeJobs?.findConflictBySession?.(projectPath, id)) ?? null;
      } catch {
        conflict = null;
      }
      if (conflict) {
        throw new ConflictException(
          `Нельзя удалить чат: идёт разрешение конфликта слияния ветки ${conflict.branch}. Завершите или отмените разрешение конфликта.`,
        );
      }
      let activeJob: Awaited<ReturnType<WorktreeMergeJobsService['getActiveJob']>> | null =
        null;
      try {
        activeJob = (await this.mergeJobs?.getActiveJob?.(projectPath)) ?? null;
      } catch {
        activeJob = null;
      }
      if (activeJob && activeJob.sessionId === id) {
        throw new ConflictException(
          `Нельзя удалить чат: выполняется вмерживание ветки ${
            activeJob.branch || session.worktree?.branch || 'worktree'
          } (job ${activeJob.jobId}). Дождитесь завершения мержа.`,
        );
      }
    }

    // Активный прогон: просим воркер остановиться и ждём завершения, чтобы не
    // снести каталог worktree/артефакты под работающим harness.
    const activeRun = await this.findActiveRunBySession(id).catch(() => null);
    if (activeRun) {
      try {
        if (!this.harnessRuns) throw new Error('HarnessRunnerService недоступен');
        await this.harnessRuns.stopRun(id);
      } catch (error) {
        throw new ConflictException(
          `Не удалось остановить активный прогон сессии для удаления: ${
            error instanceof Error ? error.message : String(error)
          }. Дождитесь завершения или остановите генерацию вручную и повторите.`,
        );
      }
      const finished = await this.waitForActiveRunToFinish(
        id,
        DELETE_ACTIVE_RUN_TIMEOUT_MS,
      );
      if (!finished) {
        throw new ConflictException(
          'Не удалось остановить активный прогон сессии за отведённое время — чат и его worktree не удалены. Дождитесь завершения прогона или остановите генерацию вручную и повторите.',
        );
      }
      try {
        await this.harnessRuns?.waitForRunArtifactsCleanup?.(id);
      } catch {
        // Best-effort: даже если cleanupRun не завершился, ниже удалим артефакты сами.
      }
    }

    // Перечитываем сессию после завершения прогона: gateway мог сохранить
    // актуальный opencodeSessionId и обновить worktree.
    const fresh =
      (await this.sessions.findOne({ where: { id, ownerId } }).catch(() => null)) ?? session;

    const opencodeSessionIds = new Set<string>();
    const addOpencodeSessionId = (value: unknown) => {
      if (typeof value === 'string' && value.trim()) opencodeSessionIds.add(value.trim());
    };
    addOpencodeSessionId(fresh.opencodeSessionId);
    try {
      const runs = await this.runs.find({ where: { sessionId: id } });
      for (const run of runs ?? []) addOpencodeSessionId(run.opencodeSessionId);
    } catch {
      // Ошибка чтения прогонов не должна блокировать удаление чата.
    }

    // Связанные сессии OpenCode удаляем до очистки worktree: CLI запускается в
    // каталоге проекта/ветки и не зависит от уже удалённой БД-записи.
    const opencodeProjectPath = fresh.worktree?.path || projectPath || undefined;
    for (const opencodeSessionId of opencodeSessionIds) {
      try {
        await this.opencode?.deleteSession(opencodeSessionId, {
          projectPath: opencodeProjectPath,
        });
      } catch {
        // Best-effort: недоступность OpenCode не блокирует удаление чата.
      }
    }

    if (projectPath && fresh.worktree) {
      try {
        await this.worktrees.cleanup(projectPath, fresh.worktree, id);
      } catch {
        // Best-effort: ошибки git логируются cleanup и не отменяют удаление.
      }
    }

    if (projectPath) {
      try {
        await this.mergeJobs?.removeConflictsForSession?.(projectPath, id);
      } catch {
        // Best-effort: состояние конфликтов не должно мешать удалению записи.
      }
    }

    try {
      await this.harnessRuns?.deleteSessionArtifacts(id);
    } catch {
      // Best-effort: артефакты прогонов не должны мешать удалению записи.
    }

    try {
      await this.attachments?.removeSessionAttachments?.(id);
    } catch {
      // Best-effort: вложения сессии не должны мешать удалению записи.
    }

    // Запись сессии удаляем последней — каскад сообщений/прогонов.
    await this.sessions.remove(fresh);
    return { ok: true };
  }

  async getMessages(ownerId: string, id: string) {
    await this.findOwned(ownerId, id);
    return this.messages.find({
      where: { sessionId: id },
      order: { createdAt: 'ASC' },
    });
  }

  async findOwnedMessage(ownerId: string, sessionId: string, messageId: string) {
    await this.findOwned(ownerId, sessionId);
    const message = await this.messages.findOne({
      where: { id: messageId, sessionId },
    });
    if (!message) throw new NotFoundException('Сообщение не найдено');
    return message;
  }

  /**
   * Привязывает комментарий LLM к действию harness внутри сообщения.
   * Сообщение может обновляться параллельно (несколько комментариев в одном
   * сообщении), поэтому читаем и меняем JSONB под блокировкой строки.
   */
  async setActionComment(
    ownerId: string,
    sessionId: string,
    messageId: string,
    actionId: string,
    comment: OpencodeActionComment,
  ): Promise<OpencodeActionComment> {
    await this.findOwned(ownerId, sessionId);
    const safeComment = sanitizeForStorage({
      ...comment,
      text: stripNullChars(comment.text).trim(),
    });

    return this.messages.manager.transaction(async (manager) => {
      const repo = manager.getRepository(Message);
      const message = await repo
        .createQueryBuilder('message')
        .setLock('pessimistic_write')
        .where('message.id = :messageId', { messageId })
        .andWhere('message.sessionId = :sessionId', { sessionId })
        .getOne();
      if (!message) throw new NotFoundException('Сообщение не найдено');

      const actions = message.actions ?? [];
      const index = actions.findIndex((item) => item.id === actionId);
      if (index === -1) throw new NotFoundException('Действие не найдено');

      const nextActions = actions.slice();
      nextActions[index] = { ...actions[index], comment: safeComment };
      message.actions = nextActions;
      await repo.save(message);
      return safeComment;
    });
  }

  async addMessage(
    sessionId: string,
    role: MessageRole,
    content: string,
    extra?: {
      id?: string;
      actions?: OpencodeAction[] | null;
      meta?: MessageMeta | null;
    },
  ) {
    const actions = extra?.actions?.length
      ? sanitizeForStorage(extra.actions)
      : null;
    const meta = extra?.meta ? sanitizeForStorage(extra.meta) : null;
    const message = this.messages.create({
      ...(extra?.id ? { id: extra.id } : {}),
      sessionId,
      role,
      content: stripNullChars(content),
      actions,
      meta,
    });
    const saved = await this.messages.save(message);
    await this.sessions.update({ id: sessionId }, { updatedAt: new Date() });
    return saved;
  }

  async setOpencodeSession(sessionId: string, opencodeSessionId: string) {
    await this.sessions.update({ id: sessionId }, { opencodeSessionId });
  }

  async createRun(input: {
    id: string;
    sessionId: string;
    assistantMessageId: string;
    opencodeSessionId?: string | null;
    sentAt?: number | null;
  }) {
    const run = this.runs.create({
      id: input.id,
      sessionId: input.sessionId,
      assistantMessageId: input.assistantMessageId,
      opencodeSessionId: input.opencodeSessionId ?? null,
      status: SessionRunStatus.STARTING,
      error: null,
      sentAt:
        typeof input.sentAt === 'number' && Number.isFinite(input.sentAt)
          ? input.sentAt
          : null,
      startedAt: null,
      finishedAt: null,
    });
    return this.runs.save(run);
  }

  async updateRun(
    id: string,
    patch: Partial<
      Pick<
        SessionRun,
        'status' | 'error' | 'opencodeSessionId' | 'finishedAt' | 'startedAt'
      >
    >,
  ) {
    await this.runs.update({ id }, patch);
  }

  async finishRun(id: string, status: SessionRunStatus, error: string | null = null) {
    await this.runs.update({ id }, { status, error, finishedAt: new Date() });
  }

  async listActiveRuns() {
    return this.runs.find({
      where: { status: In([SessionRunStatus.STARTING, SessionRunStatus.RUNNING]) },
      order: { createdAt: 'ASC' },
    });
  }

  async findActiveRunBySession(sessionId: string) {
    return this.runs.findOne({
      where: {
        sessionId,
        status: In([SessionRunStatus.STARTING, SessionRunStatus.RUNNING]),
      },
      order: { createdAt: 'DESC' },
    });
  }

  /**
   * Сохраняет id сессии OpenCode и в самой AI-сессии, и в строке прогона.
   * Вызывается синхронно (с await) из gateway, чтобы id не терялся при F5/рестарте.
   */
  async setOpencodeSessionForRun(
    runId: string,
    sessionId: string,
    opencodeSessionId: string,
  ) {
    await this.sessions.update({ id: sessionId }, { opencodeSessionId });
    await this.runs.update({ id: runId }, { opencodeSessionId });
  }

  async touchTitle(sessionId: string, title: string) {
    const next = stripNullChars(title).slice(0, 80);
    await this.sessions.update({ id: sessionId }, { title: next });
    return next;
  }

  /**
   * Обновляет заголовок сессии из OpenCode, только если он изменился.
   * Возвращает новое название либо `null`, если менять нечего.
   */
  async updateTitleIfChanged(sessionId: string, title: string) {
    const next = stripNullChars(title).trim().slice(0, 80);
    if (!next) return null;
    const session = await this.sessions.findOne({ where: { id: sessionId } });
    if (!session || session.title === next) return null;
    await this.sessions.update({ id: sessionId }, { title: next });
    return next;
  }
}
