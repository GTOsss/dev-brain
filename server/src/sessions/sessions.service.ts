import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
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
import type {
  MessageMeta,
  OpencodeAction,
  OpencodeActionComment,
} from '../opencode/opencode.types';
import { sanitizeForStorage, stripNullChars } from '../common/sanitize';
import { buildSessionOrigin, type SessionOrigin } from './session-origin';
import { WorktreesService } from '../worktrees/worktrees.service';
import type { SessionWorktree, WorktreeMergeResult } from '../worktrees/worktree.types';
import {
  buildWorktreeCommitMessageVars,
  renderWorktreeCommitMessage,
  WORKTREE_COMMIT_MESSAGE_TEMPLATE,
} from '../worktrees/worktree-commit-message';
import { ProjectSettingsService } from '../languages/registry/project-settings.service';

@Injectable()
export class SessionsService {
  /**
   * Идущие ручные создания worktree по сессии: отправка сообщения ждёт их
   * завершения, чтобы harness не стартовал в основном каталоге, пока ветка
   * ещё создаётся.
   */
  private readonly pendingWorktreeCreations = new Map<string, Promise<unknown>>();

  constructor(
    @InjectRepository(Session) private readonly sessions: Repository<Session>,
    @InjectRepository(Message) private readonly messages: Repository<Message>,
    @InjectRepository(SessionRun) private readonly runs: Repository<SessionRun>,
    @InjectRepository(Project) private readonly projects: Repository<Project>,
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly harnessPresets: HarnessPresetsService,
    private readonly worktrees: WorktreesService,
    private readonly projectSettings: ProjectSettingsService,
  ) {}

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

  /**
   * Включает режим отдельной ветки вручную (кнопка в композере), без привязки
   * к задаче. Создаёт worktree сразу, чтобы пользователь видел ветку до первого
   * сообщения. В одной сессии допускается один worktree: если он уже был
   * (в том числе вмержен или потерян), повторное создание запрещено.
   */
  async enableWorktree(
    ownerId: string,
    sessionId: string,
  ): Promise<{ session: Session; worktree: SessionWorktree }> {
    const pending = this.performEnableWorktree(ownerId, sessionId);
    this.pendingWorktreeCreations.set(sessionId, pending);
    try {
      return await pending;
    } finally {
      if (this.pendingWorktreeCreations.get(sessionId) === pending) {
        this.pendingWorktreeCreations.delete(sessionId);
      }
    }
  }

  /** Дожидается идущего ручного создания worktree сессии, если оно есть. */
  async waitForWorktreeCreation(sessionId: string): Promise<void> {
    const pending = this.pendingWorktreeCreations.get(sessionId);
    if (!pending) return;
    await pending.catch(() => undefined);
  }

  private async performEnableWorktree(
    ownerId: string,
    sessionId: string,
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

    const worktree = await this.worktrees.createForSession({
      sessionId,
      projectId: project.id,
      projectPath: project.path,
      taskId: null,
      sessionTitle: session.title,
      originText: session.origin?.text ?? null,
      projectName: project.name,
    });
    session.worktree = worktree;
    const saved = await this.sessions.save(session);
    return { session: saved, worktree };
  }

  /**
   * Вмерживает сессионную ветку worktree в основную ветку и помечает сессию.
   * Идемпотентно: для уже вмерженной ветки возвращает успешный результат без
   * повторного мержа. Сначала фиксирует факт мержа в БД, затем best-effort
   * удаляет worktree и ветку.
   */
  async mergeWorktree(
    ownerId: string,
    sessionId: string,
  ): Promise<{ session: Session; merge: WorktreeMergeResult }> {
    const session = await this.findOwned(ownerId, sessionId);
    const worktree = session.worktree;
    if (!worktree) {
      throw new BadRequestException('У сессии нет отдельной ветки (worktree)');
    }
    if (worktree.mergedAt) {
      return {
        session,
        merge: {
          merged: true,
          branch: worktree.branch,
          commitHash: null,
          committedChanges: false,
          alreadyMerged: true,
        },
      };
    }
    const activeRun = await this.findActiveRunBySession(sessionId);
    if (activeRun) {
      throw new BadRequestException(
        'Сессия ещё выполняется — дождитесь завершения или остановите генерацию',
      );
    }
    const project = await this.projects.findOne({
      where: { id: session.projectId, ownerId },
    });
    if (!project) throw new NotFoundException('Проект сессии не найден');

    let template = WORKTREE_COMMIT_MESSAGE_TEMPLATE;
    try {
      const settings = await this.projectSettings.getEffective(project.path);
      template =
        settings.git?.worktreeCommitMessageTemplate?.trim() || WORKTREE_COMMIT_MESSAGE_TEMPLATE;
    } catch {
      // Ошибка чтения настроек не должна блокировать мерж — используем дефолтный шаблон.
    }
    const commitMessage = renderWorktreeCommitMessage(
      template,
      buildWorktreeCommitMessageVars(worktree, session, project.name),
    );
    const merge = await this.worktrees.merge({
      projectPath: project.path,
      worktree,
      commitMessage,
    });
    session.worktree = {
      ...worktree,
      path: null,
      mergedAt: new Date().toISOString(),
      missingAt: null,
    };
    const saved = await this.sessions.save(session);
    await this.worktrees.cleanup(project.path, worktree).catch(() => undefined);
    return { session: saved, merge };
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
      const session = await this.findOwned(ownerId, sessionId);
      if (!session.worktree) {
        throw new BadRequestException('У сессии нет отдельной ветки (worktree)');
      }
      return this.mergeWorktree(ownerId, session.id);
    }

    const branch = input.branch?.trim();
    const cwd = input.cwd?.trim();
    if (!branch && !cwd) {
      throw new BadRequestException(
        'Укажите сессию, ветку worktree или рабочий каталог worktree',
      );
    }

    const sessions = await this.sessions.find({ where: { ownerId } });
    let match: Session | null = null;

    if (branch) {
      const matches = sessions.filter((session) => session.worktree?.branch === branch);
      if (matches.length === 0) {
        throw new BadRequestException(`Сессия с веткой worktree не найдена: ${branch}`);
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
        throw new BadRequestException(
          'Текущий каталог не является worktree-каталогом активной сессии',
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
      throw new BadRequestException('Worktree-сессия не найдена');
    }
    return this.mergeWorktree(ownerId, match.id);
  }

  /**
   * Сверяет активные worktree из списка сессий с реальным состоянием git:
   * помечает вмержённые (ветка уже в основной) и потерянные (ветки нет).
   * Возвращает изменённые сессии, чтобы контроллер разослал `session:updated`.
   */
  async reconcileWorktrees(sessions: Session[]): Promise<Session[]> {
    const active = sessions.filter(
      (session) =>
        session.worktree && !session.worktree.mergedAt && !session.worktree.missingAt,
    );
    if (active.length === 0) return [];

    const projectPaths = new Map<string, string | null>();
    const changed: Session[] = [];
    for (const session of active) {
      const worktree = session.worktree;
      if (!worktree) continue;
      let projectPath = projectPaths.get(session.projectId);
      if (projectPath === undefined) {
        const project = await this.projects
          .findOne({ where: { id: session.projectId } })
          .catch(() => null);
        projectPath = project?.path ?? null;
        projectPaths.set(session.projectId, projectPath);
      }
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
        changed.push(session);
        if (next.mergedAt) {
          await this.worktrees.cleanup(projectPath, worktree).catch(() => undefined);
        }
      } catch {
        // Сверка не должна ломать список сессий — оставляем запись как была.
      }
    }
    return changed;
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
    if (dto.harnessPresetId !== undefined) {
      const presetId =
        dto.harnessPresetId === null
          ? null
          : this.harnessPresets.requirePresetId(dto.harnessPresetId);
      session.harnessPresetId = presetId;
      await this.users.update({ id: ownerId }, { harnessPresetId: presetId });
    }

    return this.sessions.save(session);
  }

  async remove(ownerId: string, id: string) {
    const session = await this.findOwned(ownerId, id);
    await this.sessions.remove(session);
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
  }) {
    const run = this.runs.create({
      id: input.id,
      sessionId: input.sessionId,
      assistantMessageId: input.assistantMessageId,
      opencodeSessionId: input.opencodeSessionId ?? null,
      status: SessionRunStatus.STARTING,
      error: null,
      finishedAt: null,
    });
    return this.runs.save(run);
  }

  async updateRun(
    id: string,
    patch: Partial<
      Pick<SessionRun, 'status' | 'error' | 'opencodeSessionId' | 'finishedAt'>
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
