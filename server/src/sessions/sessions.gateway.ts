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
import { OpencodeService } from '../opencode/opencode.service';
import { HarnessPresetsService } from '../harness/harness-presets.service';
import { MessageRole } from '../entities/message.entity';
import { JwtUser } from '../auth/jwt-user';
import type {
  MessageMeta,
  OpencodeAction,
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
 */
@WebSocketGateway({ cors: { origin: true, credentials: true } })
export class SessionsGateway implements OnGatewayConnection {
  @WebSocketServer()
  server: Server;

  private readonly activeSessions = new Set<string>();
  private readonly liveSessions = new Map<string, LiveSessionState>();

  constructor(
    private readonly jwt: JwtService,
    private readonly sessions: SessionsService,
    private readonly opencode: OpencodeService,
    private readonly harnessPresets: HarnessPresetsService,
  ) {}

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
    const live: LiveSessionState = {
      text: '',
      reasoning: '',
      status: null,
      actions: [],
      timeline: [],
    };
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
        let full = '';
        let actions: OpencodeAction[] = [];
        let meta: MessageMeta | null = null;
        const assistantMessageId = randomUUID();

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
        const result = await this.opencode.run(project.path, opencodePrompt, {
          sessionId: session.opencodeSessionId,
          model,
          onSessionId: (opencodeSessionId) => {
            void this.sessions
              .setOpencodeSession(sessionId, opencodeSessionId)
              .catch(() => undefined);
          },
          onEvent: (event) => {
            if (event.type === 'delta') {
              live.text += event.content;
              appendLiveSegment(live.timeline, 'text', event.content);
              this.server.to(room).emit('message:delta', {
                sessionId,
                delta: event.content,
              });
            } else if (event.type === 'reasoning') {
              live.reasoning += event.content;
              appendLiveSegment(live.timeline, 'reasoning', event.content);
              this.server.to(room).emit('message:reasoning', {
                sessionId,
                delta: event.content,
              });
            } else if (event.type === 'status') {
              live.status = event.content || null;
              this.server.to(room).emit('message:status', {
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
              this.server.to(room).emit('tool:event', {
                sessionId,
                type: 'tool',
                content: event.content,
                action: event.action,
              });
            } else if (event.type === 'error') {
              this.server.to(room).emit('tool:event', {
                sessionId,
                type: 'error',
                content: event.content,
              });
            }
          },
        });

        full = result.text;
        actions = result.actions;
        meta = {
          sessionId: result.sessionId,
          usage: result.usage,
          steps: result.steps,
          reasoning: result.reasoning || null,
          timeline: result.timeline.length > 0 ? result.timeline : null,
          files: result.files.length > 0 ? result.files : null,
        };
        if (result.error && !full) {
          full = `Ошибка OpenCode: ${result.error}`;
        }

        const assistantMessage = await this.sessions.addMessage(
          sessionId,
          MessageRole.ASSISTANT,
          full || 'Пустой ответ',
          { id: assistantMessageId, actions, meta },
        );
        this.server.to(room).emit('message:done', assistantMessage);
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
}
