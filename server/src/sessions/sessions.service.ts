import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Session } from '../entities/session.entity';
import { Message, MessageRole } from '../entities/message.entity';
import { Project } from '../entities/project.entity';
import { User } from '../entities/user.entity';
import { CreateSessionDto } from './dto/create-session.dto';
import { UpdateSessionDto } from './dto/update-session.dto';
import { HarnessPresetsService } from '../harness/harness-presets.service';
import type { MessageMeta, OpencodeAction } from '../opencode/opencode.types';

@Injectable()
export class SessionsService {
  constructor(
    @InjectRepository(Session) private readonly sessions: Repository<Session>,
    @InjectRepository(Message) private readonly messages: Repository<Message>,
    @InjectRepository(Project) private readonly projects: Repository<Project>,
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly harnessPresets: HarnessPresetsService,
  ) {}

  findAll(ownerId: string, projectId?: string) {
    return this.sessions.find({
      where: projectId ? { ownerId, projectId } : { ownerId },
      order: { updatedAt: 'DESC' },
    });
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

    if (dto.title !== undefined) session.title = dto.title.trim();
    if (dto.harnessEnabled !== undefined) {
      session.harnessEnabled = dto.harnessEnabled;
      // Запоминаем выбор пользователя, чтобы новые сессии открывались с тем же harness.
      await this.users.update({ id: ownerId }, { harnessEnabled: dto.harnessEnabled });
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

  async addMessage(
    sessionId: string,
    role: MessageRole,
    content: string,
    extra?: { id?: string; actions?: OpencodeAction[] | null; meta?: MessageMeta | null },
  ) {
    const message = this.messages.create({
      ...(extra?.id ? { id: extra.id } : {}),
      sessionId,
      role,
      content,
      actions: extra?.actions?.length ? extra.actions : null,
      meta: extra?.meta ?? null,
    });
    const saved = await this.messages.save(message);
    await this.sessions.update({ id: sessionId }, { updatedAt: new Date() });
    return saved;
  }

  async setOpencodeSession(sessionId: string, opencodeSessionId: string) {
    await this.sessions.update({ id: sessionId }, { opencodeSessionId });
  }

  async touchTitle(sessionId: string, title: string) {
    const next = title.slice(0, 80);
    await this.sessions.update({ id: sessionId }, { title: next });
    return next;
  }
}
