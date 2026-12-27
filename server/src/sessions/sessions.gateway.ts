import { OnModuleInit } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'crypto';
import { Server, Socket } from 'socket.io';
import { SessionsService } from './sessions.service';
import { HarnessRunnerService } from '../opencode/harness-runner.service';
import { HarnessPresetsService } from '../harness/harness-presets.service';
import { MessageRole } from '../entities/message.entity';
import { JwtUser } from '../auth/jwt-user';
import type { HarnessJob } from '../opencode/harness-runner.types';
import type {
  MessageMeta,
  OpencodeAction,
  OpencodeEvent,
  OpencodeTimelineSegment,
} from '../opencode/opencode.types';

interface AuthenticatedSocket extends Socket {
  data: { user?: JwtUser };
}

interface LiveSessionState {
  text: string;
  reasoning: string;
  status: string | null;
  actions: OpencodeAction[];
  timeline: OpencodeTimelineSegment[];
}

function createLiveState(): LiveSessionState {
  return {
    text: '',
    reasoning: '',
    status: null,
    actions: [],
    timeline: [],
  };
}

function appendLiveSegment(
  timeline: OpencodeTimelineSegment[],
  type: 'text' | 'reasoning',
  chunk: string,
) {
  const last = timeline[timeline.length - 1];
  if (last?.type === type) {
    last.content += chunk;
  } else {
    timeline.push({ type, content: chunk });
  }
}

/**
 * Потоковая синхронизация AI-сессий с UI.
 *
 * События и структура live-состояния повторяют подход corp-brain:
 * `session:state` при подключении/переподключении отдаёт накопленные
 * рассуждения, текст, статус, действия и хронологию, чтобы UI мог
 * восстановиться без потери уже полученных данных.
 *
 * Запуск OpenCode вынесен в detached-процесс (HarnessRunnerService), поэтому
 * перезапуск NestJS-сервера не прерывает генерацию: при старте gateway
 * подхватывает незавершённые прогоны и продолжает их вести.
 */
@WebSocketGateway({ cors: { origin: true, credentials: true } })
export class SessionsGateway implements OnGatewayConnection, OnModuleInit {
  @WebSocketServer()
  server: Server;

  private readonly activeSessions = new Set<string>();
  private readonly liveSessions = new Map<string, LiveSessionState>();

  constructor(
    private readonly jwt: JwtService,
    private readonly sessions: SessionsService,
    private readonly harnessRuns: HarnessRunnerService,
    private readonly harnessPresets: HarnessPresetsService,
  ) {}

  async onModuleInit() {
    let pending: string[] = [];
    try {
      pending = await this.harnessRuns.listPendingSessions();
    } catch {
      pending = [];
    }
    for (const sessionId of pending) {
      if (this.activeSessions.has(sessionId)) continue;
      this.resumeRun(sessionId);
    }
  }

  async handleConnection(client: AuthenticatedSocket) {
    const token: string | undefined = client.handshake.auth?.token;
    if (!token) {
      client.disconnect();
      return;
    }
    try {
      const payload = await this.jwt.verifyAsync(token);
      client.data.user = { id: payload.sub, username: payload.username, role: payload.role };
    } catch {
      client.disconnect();
    }
  }

  @SubscribeMessage('session:join')
  async onJoin(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() body: { sessionId: string },
  ) {
    const user = client.data.user;
    if (!user || !body?.sessionId) return;
    try {
      await this.sessions.findOwned(user.id, body.sessionId);
      await client.join(`session:${body.sessionId}`);
      const live = this.liveSessions.get(body.sessionId);
      client.emit('session:state', {
        sessionId: body.sessionId,
        pending: this.activeSessions.has(body.sessionId),
        ...(live
          ? {
              streaming: live.text,
              reasoningStreaming: live.reasoning,
              liveStatus: live.status,
              liveActions: live.actions,
              liveTimeline: live.timeline,
            }
          : {}),
      });
    } catch {
      client.emit('session:error', {
        sessionId: body.sessionId,
        message: 'Сессия не найдена или нет доступа',
      });
    }
  }

  @SubscribeMessage('session:leave')
  async onLeave(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() body: { sessionId: string },
  ) {
    if (!body?.sessionId) return;
    await client.leave(`session:${body.sessionId}`);
  }

  @SubscribeMessage('session:send')
  async onSend(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() body: { sessionId: string; content?: string },
  ) {
    const user = client.data.user;
    if (!user || !body?.sessionId) return;
    const sessionId = body.sessionId;
    const content = (body.content ?? '').trim();
    if (!content) return;

    let session: Awaited<ReturnType<SessionsService['findOwnedWithProject']>>['session'];
    let project: Awaited<ReturnType<SessionsService['findOwnedWithProject']>>['project'];
    try {
      ({ session, project } = await this.sessions.findOwnedWithProject(user.id, sessionId));
    } catch {
      client.emit('session:error', {
        sessionId,
        message: 'Сессия не найдена или нет доступа',
      });
      return;
    }

    if (this.activeSessions.has(sessionId)) {
      client.emit('session:error', {
        sessionId,
        message: 'В этой сессии уже идёт генерация ответа, дождитесь завершения',
      });
      return;
    }

    this.activeSessions.add(sessionId);
    const room = `session:${sessionId}`;
    const live = createLiveState();
    this.liveSessions.set(sessionId, live);

    try {
      // Гарантируем, что отправитель в комнате сессии, даже если session:join ещё не выполнился.
      await client.join(room);

      const userMessage = await this.sessions.addMessage(
        sessionId,
        MessageRole.USER,
        content,
      );
      this.server.to(room).emit('message:created', userMessage);

      const existing = await this.sessions.getMessages(user.id, sessionId);
      if (existing.filter((m) => m.role === MessageRole.USER).length === 1) {
        const title = content.length > 50 ? `${content.slice(0, 50)}…` : content;
        if (title) {
          const savedTitle = await this.sessions.touchTitle(sessionId, title);
          this.server.to(room).emit('session:updated', { sessionId, title: savedTitle });
        }
      }

      try {
        // Если у сессии ещё нет сессии OpenCode, передаём последние сообщения как контекст.
        let opencodePrompt = content;
        if (!session.opencodeSessionId) {
          const priorHistory = existing
            .filter((m) => m.id !== userMessage.id)
            .filter((m) => m.role === MessageRole.USER || m.role === MessageRole.ASSISTANT)
            .slice(-10);
          if (priorHistory.length > 0) {
            const transcript = priorHistory
              .map((m) => {
                return `${m.role === MessageRole.USER ? 'Пользователь' : 'Ассистент'}: ${m.content.slice(0, 2000)}`;
              })
              .join('\n\n');
            opencodePrompt = `Контекст предыдущей переписки:\n${transcript}\n\nТекущий запрос:\n${content}`;
          }
        }

        const preset = this.harnessPresets.findPreset(session.harnessPresetId) ?? null;
        const model = await this.harnessPresets.resolveModel(preset);
        const assistantMessageId = randomUUID();
        const job = await this.harnessRuns.startRun({
          sessionId,
          assistantMessageId,
          projectPath: project.path,
          prompt: opencodePrompt,
          opencodeSessionId: session.opencodeSessionId,
          model: model ?? null,
        });
        await this.consumeRun(job, live);
      } catch (error) {
        const text = `Ошибка при обращении к OpenCode: ${error instanceof Error ? error.message : String(error)}`;
        const assistantMessage = await this.sessions.addMessage(
          sessionId,
          MessageRole.ASSISTANT,
          text,
        );
        this.server.to(room).emit('message:done', assistantMessage);
      }
    } finally {
      this.activeSessions.delete(sessionId);
      this.liveSessions.delete(sessionId);
    }
  }

  /** Подхватывает прогон, оставшийся на диске после перезапуска сервера. */
  private resumeRun(sessionId: string) {
    const live = createLiveState();
    this.activeSessions.add(sessionId);
    this.liveSessions.set(sessionId, live);

    void (async () => {
      try {
        const job = await this.harnessRuns.getJob(sessionId);
        const session = await this.sessions.findById(sessionId);
        if (!job || !session) {
          await this.harnessRuns.cleanupRun(sessionId);
          return;
        }
        await this.consumeRun(job, live);
      } catch {
        // Если не удалось сохранить результат, каталог прогона остаётся для
        // повторной попытки при следующем старте сервера.
      } finally {
        this.activeSessions.delete(sessionId);
        this.liveSessions.delete(sessionId);
      }
    })();
  }

  /** Следит за detached-прогоном, транслирует события в UI и сохраняет ответ. */
  private async consumeRun(job: HarnessJob, live: LiveSessionState): Promise<void> {
    const sessionId = job.sessionId;
    const room = `session:${sessionId}`;

    const result = await this.harnessRuns.followRun(sessionId, {
      onSessionId: (opencodeSessionId) => {
        void this.sessions
          .setOpencodeSession(sessionId, opencodeSessionId)
          .catch(() => undefined);
      },
      onEvent: (event) => this.applyLiveEvent(sessionId, live, event),
    });

    let full = result?.text ?? live.text;
    const actions = result?.actions ?? live.actions;

    if (!result) {
      const message = 'Процесс OpenCode завершился неожиданно';
      this.emitToRoom(room, 'tool:event', {
        sessionId,
        type: 'error',
        content: message,
      });
      if (!full) full = `Ошибка OpenCode: ${message}`;
    }

    const meta: MessageMeta = result
      ? {
          sessionId: result.sessionId,
          usage: result.usage,
          steps: result.steps,
          reasoning: result.reasoning || null,
          timeline: result.timeline.length > 0 ? result.timeline : null,
          files: result.files.length > 0 ? result.files : null,
        }
      : {
          timeline: live.timeline.length > 0 ? live.timeline : null,
        };

    if (result?.error && !full) {
      full = `Ошибка OpenCode: ${result.error}`;
    }

    // Идемпотентность: если сообщение уже успели записать до падения
    // сервера, повторно его не создаём (id выделен заранее в job.json).
    let assistantMessage = await this.sessions.findMessageById(job.assistantMessageId);
    if (!assistantMessage) {
      assistantMessage = await this.sessions.addMessage(
        sessionId,
        MessageRole.ASSISTANT,
        full || 'Пустой ответ',
        { id: job.assistantMessageId, actions, meta },
      );
    }
    this.emitToRoom(room, 'message:done', assistantMessage);
    await this.harnessRuns.cleanupRun(sessionId);
  }

  private applyLiveEvent(sessionId: string, live: LiveSessionState, event: OpencodeEvent) {
    const room = `session:${sessionId}`;

    if (event.type === 'delta') {
      live.text += event.content;
      appendLiveSegment(live.timeline, 'text', event.content);
      this.emitToRoom(room, 'message:delta', {
        sessionId,
        delta: event.content,
      });
    } else if (event.type === 'reasoning') {
      live.reasoning += event.content;
      appendLiveSegment(live.timeline, 'reasoning', event.content);
      this.emitToRoom(room, 'message:reasoning', {
        sessionId,
        delta: event.content,
      });
    } else if (event.type === 'status') {
      live.status = event.content || null;
      this.emitToRoom(room, 'message:status', {
        sessionId,
        status: event.content,
      });
    } else if (event.type === 'tool') {
      const index = live.actions.findIndex((action) => action.id === event.action.id);
      if (index === -1) {
        live.actions.push(event.action);
        live.timeline.push({ type: 'action', actionId: event.action.id });
      } else {
        live.actions[index] = event.action;
      }
      this.emitToRoom(room, 'tool:event', {
        sessionId,
        type: 'tool',
        content: event.content,
        action: event.action,
      });
    } else if (event.type === 'error') {
      this.emitToRoom(room, 'tool:event', {
        sessionId,
        type: 'error',
        content: event.content,
      });
    }
  }

  private emitToRoom(room: string, event: string, payload: unknown) {
    if (!this.server) return;
    this.server.to(room).emit(event, payload);
  }
}
