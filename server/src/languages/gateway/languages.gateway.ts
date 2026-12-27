import { Injectable, Logger } from '@nestjs/common';
import type { IncomingMessage, Server as HttpServer } from 'http';
import type { Duplex } from 'stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { ProjectsService } from '../../projects/projects.service';
import { LanguageTicketService } from './language-ticket.service';
import { GatewaySession } from './gateway-session';
import { LanguageRegistryService } from '../registry/language-registry.service';
import { LanguagePackLoader } from '../registry/language-pack.loader';
import { ProjectSettingsService } from '../registry/project-settings.service';
import { WorkspaceFilesService } from '../workspace/workspace-files.service';
import { ProviderStatusService } from '../providers/provider-status.service';
import { LanguageSessionRegistry } from './language-session-registry.service';

/**
 * Raw WebSocket endpoint `/ws/languages?ticket=...`.
 * Проверяет одноразовый тикет, доступ к проекту и создаёт LSP-сессию шлюза.
 */
@Injectable()
export class LanguagesGateway {
  private readonly logger = new Logger(LanguagesGateway.name);
  private wss: WebSocketServer | null = null;
  private attachedServer: HttpServer | null = null;

  constructor(
    private readonly tickets: LanguageTicketService,
    private readonly projects: ProjectsService,
    private readonly registry: LanguageRegistryService,
    private readonly loader: LanguagePackLoader,
    private readonly settings: ProjectSettingsService,
    private readonly workspaceFiles: WorkspaceFilesService,
    private readonly statuses: ProviderStatusService,
    private readonly sessions: LanguageSessionRegistry,
  ) {}

  attach(httpServer: HttpServer) {
    if (this.wss) return;
    this.attachedServer = httpServer;
    this.wss = new WebSocketServer({ noServer: true });
    httpServer.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      let pathname = '';
      try {
        const url = new URL(request.url || '/', 'http://localhost');
        pathname = url.pathname;
        if (pathname !== '/ws/languages') {
          return; // не наш upgrade — пусть обрабатывает Socket.IO
        }
        void this.handleUpgrade(request, socket, head, url);
      } catch {
        // некорректный URL — оставляем сокет другим обработчикам
        if (pathname !== '/ws/languages') return;
        socket.destroy();
      }
    });
    this.logger.log('WebSocket-шлюз языков подключён: /ws/languages');
  }

  private reject(socket: Duplex, status: number, message: string) {
    try {
      const body = JSON.stringify({ error: message });
      socket.write(
        `HTTP/1.1 ${status} ${status === 401 ? 'Unauthorized' : status === 403 ? 'Forbidden' : 'Bad Request'}\r\n` +
          'Content-Type: application/json; charset=utf-8\r\n' +
          `Content-Length: ${Buffer.byteLength(body)}\r\n` +
          'Connection: close\r\n\r\n' +
          body,
      );
    } catch {
      // сокет мог уже закрыться
    }
    try {
      socket.destroy();
    } catch {
      // игнорируем
    }
  }

  private async handleUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    url: URL,
  ) {
    const ticket = url.searchParams.get('ticket');
    if (!ticket) {
      this.reject(socket, 401, 'Не указан тикет языковой сессии');
      return;
    }
    let claims;
    try {
      claims = await this.tickets.consume(ticket);
    } catch (error) {
      this.reject(
        socket,
        401,
        error instanceof Error ? error.message : 'Недействительный тикет',
      );
      return;
    }
    let project;
    try {
      project = await this.projects.findOne(claims.user.id, claims.projectId);
    } catch {
      this.reject(socket, 403, 'Проект не найден или нет доступа');
      return;
    }
    if (!this.wss) {
      this.reject(socket, 503, 'Шлюз не инициализирован');
      return;
    }
    try {
      const ws = await new Promise<WebSocket>((resolve, reject) => {
        this.wss!.handleUpgrade(request, socket, head, (client) => resolve(client));
        socket.once('error', reject);
      });
      socket.removeAllListeners('error');
      ws.on('error', (error) => {
        this.logger.debug(`WS ошибка: ${String(error)}`);
      });
      new GatewaySession(ws, {
        project,
        user: claims.user,
        registry: this.registry,
        loader: this.loader,
        settings: this.settings,
        workspaceFiles: this.workspaceFiles,
        statuses: this.statuses,
        sessions: this.sessions,
        logger: this.logger,
      });
    } catch (error) {
      this.logger.warn(`Не удалось установить WebSocket: ${String(error)}`);
      try {
        socket.destroy();
      } catch {
        // игнорируем
      }
    }
  }

  close() {
    this.wss?.close();
    this.wss = null;
    if (this.attachedServer) {
      this.attachedServer = null;
    }
  }
}
