import {
  CancellationTokenSource,
  createMessageConnection,
  type CancellationToken,
  type MessageConnection,
} from 'vscode-jsonrpc/browser';
import { SEMANTIC_TOKEN_MODIFIERS, SEMANTIC_TOKEN_TYPES } from '@ai-ide/language-core';
import { api } from '@/shared/api/client';
import { WebSocketMessageReader, WebSocketMessageWriter } from './transport';

export type LspConnectionState = 'disconnected' | 'connecting' | 'initializing' | 'connected';

export interface LspClientCallbacks {
  getRootUri: () => string;
  getProjectName: () => string;
  onNotification: (method: string, params: any) => void;
  onRequest: (method: string, params: any) => Promise<any> | any;
  onStateChange: (state: LspConnectionState) => void;
  onConnected: () => void;
}

const RECONNECT_DELAYS = [500, 1000, 2000, 4000, 8000];

function buildClientCapabilities() {
  return {
    workspace: {
      configuration: false,
      workspaceFolders: true,
      applyEdit: true,
      workspaceEdit: {
        documentChanges: true,
        resourceOperations: ['create', 'rename', 'delete'],
        failureHandling: 'abort',
      },
      didChangeWatchedFiles: { dynamicRegistration: false },
      symbol: { symbolKind: { valueSet: Array.from({ length: 26 }, (_, i) => i + 1) } },
      inlayHint: { refreshSupport: true },
      semanticTokens: { refreshSupport: true },
      codeLens: { refreshSupport: true },
    },
    textDocument: {
      synchronization: { dynamicRegistration: false, willSave: false, didSave: true },
      publishDiagnostics: {
        relatedInformation: true,
        tagSupport: { valueSet: [1, 2] },
        versionSupport: true,
        codeDescriptionSupport: true,
        dataSupport: true,
      },
      completion: {
        dynamicRegistration: false,
        contextSupport: true,
        completionItem: {
          snippetSupport: true,
          commitCharactersSupport: true,
          documentationFormat: ['markdown', 'plaintext'],
          deprecatedSupport: true,
          preselectSupport: true,
          tagSupport: { valueSet: [1] },
          insertReplaceSupport: true,
          labelDetailsSupport: true,
          resolveSupport: { properties: ['documentation', 'detail', 'additionalTextEdits', 'command'] },
          insertTextModeSupport: { valueSet: [1, 2] },
        },
        completionItemKind: { valueSet: Array.from({ length: 25 }, (_, i) => i + 1) },
      },
      hover: { contentFormat: ['markdown', 'plaintext'] },
      signatureHelp: {
        signatureInformation: {
          documentationFormat: ['markdown', 'plaintext'],
          parameterInformation: { labelOffsetSupport: true },
          activeParameterSupport: true,
        },
        contextSupport: true,
      },
      definition: { linkSupport: true },
      declaration: { linkSupport: true },
      typeDefinition: { linkSupport: true },
      implementation: { linkSupport: true },
      references: {},
      documentHighlight: {},
      rename: { prepareSupport: true },
      codeAction: {
        isPreferredSupport: true,
        disabledSupport: true,
        dataSupport: true,
        resolveSupport: { properties: ['edit'] },
        codeActionLiteralSupport: {
          codeActionKind: {
            valueSet: [
              '',
              'quickfix',
              'refactor',
              'refactor.extract',
              'refactor.inline',
              'refactor.rewrite',
              'source',
              'source.organizeImports',
              'source.fixAll',
            ],
          },
        },
      },
      formatting: {},
      rangeFormatting: {},
      onTypeFormatting: {},
      semanticTokens: {
        requests: { range: true, full: { delta: false } },
        tokenTypes: [...SEMANTIC_TOKEN_TYPES],
        tokenModifiers: [...SEMANTIC_TOKEN_MODIFIERS],
        formats: ['relative'],
        overlappingTokenSupport: true,
        multilineTokenSupport: true,
      },
      inlayHint: {
        resolveSupport: { properties: ['tooltip', 'textEdits', 'label.tooltip', 'label.command'] },
      },
      foldingRange: { rangeLimit: 5000, lineFoldingOnly: true },
      documentSymbol: {
        hierarchicalDocumentSymbolSupport: true,
        symbolKind: { valueSet: Array.from({ length: 26 }, (_, i) => i + 1) },
        tagSupport: { valueSet: [1] },
        labelSupport: true,
      },
      codeLens: {},
      documentLink: { tooltipSupport: true },
      selectionRange: {},
      linkedEditingRange: {},
      callHierarchy: {},
      typeHierarchy: {},
    },
    window: {
      workDoneProgress: true,
      showDocument: { support: true },
      showMessage: { messageActionItem: { additionalPropertiesSupport: false } },
    },
    general: {
      positionEncodings: ['utf-16'],
      markdown: { parser: 'marked', version: '1.0.0' },
      regularExpressions: { engine: 'ECMAScript', version: 'ES2020' },
    },
  };
}

/**
 * Тонкий LSP-клиент AI IDE: подключается к `/ws/languages` по одноразовому
 * тикету, ведёт JSON-RPC соединение, поддерживает отмену запросов и
 * переподключение с backoff и переоткрытием документов.
 */
export class LspClient {
  private socket: WebSocket | null = null;
  private connection: MessageConnection | null = null;
  private state: LspConnectionState = 'disconnected';
  private projectId: string | null = null;
  private disposed = false;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private connectEpoch = 0;
  private initializationPromise: Promise<void> | null = null;

  constructor(private readonly callbacks: LspClientCallbacks) {}

  getState() {
    return this.state;
  }

  isConnected() {
    return this.state === 'connected';
  }

  private setState(state: LspConnectionState) {
    this.state = state;
    this.callbacks.onStateChange(state);
  }

  async connect(projectId: string): Promise<void> {
    this.disposed = false;
    if (this.projectId === projectId && (this.state === 'connected' || this.state === 'connecting')) {
      return;
    }
    if (this.projectId !== projectId) {
      this.projectId = projectId;
      this.reconnectAttempt = 0;
    }
    this.closeSocket();
    this.openSocket();
  }

  disconnect() {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.closeSocket();
    this.setState('disconnected');
  }

  reconnectNow() {
    if (!this.projectId || this.disposed) return;
    this.reconnectAttempt = 0;
    this.closeSocket();
    this.openSocket();
  }

  private closeSocket() {
    this.connectEpoch += 1;
    const connection = this.connection;
    this.connection = null;
    const socket = this.socket;
    this.socket = null;
    if (connection) {
      try {
        connection.dispose();
      } catch {
        // соединение могло уже закрыться
      }
    }
    if (socket) {
      try {
        socket.onopen = null;
        socket.onclose = null;
        socket.onerror = null;
        socket.onmessage = null;
        socket.close();
      } catch {
        // сокет уже закрыт
      }
    }
  }

  private scheduleReconnect() {
    if (this.disposed || !this.projectId) return;
    if (this.reconnectTimer !== null) return;
    const delay = RECONNECT_DELAYS[Math.min(this.reconnectAttempt, RECONNECT_DELAYS.length - 1)];
    this.reconnectAttempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.disposed || !this.projectId) return;
      this.openSocket();
    }, delay);
  }

  private async openSocket() {
    const projectId = this.projectId;
    if (!projectId || this.disposed) return;
    const epoch = ++this.connectEpoch;
    this.setState('connecting');

    let ticketInfo: { ticket: string; wsPath: string };
    try {
      ticketInfo = await api<{ ticket: string; wsPath: string }>(
        `/projects/${projectId}/language-session`,
        { method: 'POST' },
      );
    } catch (error) {
      console.warn('[lsp] Не удалось получить тикет:', error);
      this.setState('disconnected');
      this.scheduleReconnect();
      return;
    }
    if (epoch !== this.connectEpoch || this.disposed) return;

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}${ticketInfo.wsPath}`;
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch (error) {
      console.warn('[lsp] Ошибка создания WebSocket:', error);
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.onopen = () => {
      if (epoch !== this.connectEpoch) return;
      this.attachConnection(socket, epoch);
    };
    socket.onerror = () => {
      // onclose вызовет переподключение
    };
    socket.onclose = () => {
      if (epoch !== this.connectEpoch) return;
      this.connection?.dispose();
      this.connection = null;
      this.socket = null;
      this.setState('disconnected');
      this.scheduleReconnect();
    };
  }

  private attachConnection(socket: WebSocket, epoch: number) {
    const reader = new WebSocketMessageReader(socket);
    const writer = new WebSocketMessageWriter(socket);
    const connection = createMessageConnection(reader, writer);
    this.connection = connection;
    connection.onNotification((method: string, params: any) => {
      try {
        this.callbacks.onNotification(method, params);
      } catch (error) {
        console.warn(`[lsp] Ошибка обработчика нотификации ${method}:`, error);
      }
    });
    connection.onRequest(async (method: string, params: any) => {
      try {
        return await this.callbacks.onRequest(method, params);
      } catch (error) {
        console.warn(`[lsp] Ошибка обработчика запроса ${method}:`, error);
        return null;
      }
    });
    connection.onError((error) => {
      console.debug('[lsp] Ошибка соединения:', error);
    });
    connection.listen();
    this.initializationPromise = this.initialize(connection, epoch);
  }

  private async initialize(connection: MessageConnection, epoch: number) {
    this.setState('initializing');
    try {
      await connection.sendRequest('initialize', {
        processId: null,
        clientInfo: { name: 'AI IDE Web', version: '0.1.0' },
        locale: 'ru',
        rootUri: this.callbacks.getRootUri(),
        workspaceFolders: [
          { uri: this.callbacks.getRootUri(), name: this.callbacks.getProjectName() },
        ],
        capabilities: buildClientCapabilities(),
      });
      if (epoch !== this.connectEpoch) return;
      connection.sendNotification('initialized', {});
      this.reconnectAttempt = 0;
      this.setState('connected');
      this.callbacks.onConnected();
    } catch (error) {
      console.warn('[lsp] initialize не удался:', error);
      if (epoch !== this.connectEpoch) return;
      this.closeSocket();
      this.setState('disconnected');
      this.scheduleReconnect();
    } finally {
      this.initializationPromise = null;
    }
  }

  notify(method: string, params: any) {
    if (!this.connection || this.state !== 'connected') return;
    try {
      this.connection.sendNotification(method, params);
    } catch (error) {
      console.debug(`[lsp] notify ${method}:`, error);
    }
  }

  async request<T = any>(
    method: string,
    params: any,
    token?: CancellationToken | { isCancellationRequested: boolean; onCancellationRequested: (listener: () => void) => { dispose(): void } },
  ): Promise<T | null> {
    if (!this.connection) return null;
    if (this.state === 'initializing' && this.initializationPromise) {
      await this.initializationPromise.catch(() => undefined);
    }
    if (!this.connection || this.state !== 'connected') return null;
    const source = new CancellationTokenSource();
    let linked: { dispose(): void } | null = null;
    if (token) {
      if (token.isCancellationRequested) {
        source.cancel();
        source.dispose();
        return null;
      }
      linked = token.onCancellationRequested(() => source.cancel());
    }
    try {
      return (await this.connection.sendRequest(method, params, source.token)) as T;
    } catch (error: any) {
      const code = error?.code;
      const message = String(error?.message ?? error ?? '');
      if (code === -32800 || /cancel/i.test(message) || /Pending response rejected/i.test(message)) {
        return null;
      }
      if (code === -32601 || /method not found/i.test(message)) {
        return null;
      }
      console.debug(`[lsp] request ${method} завершился ошибкой:`, message);
      return null;
    } finally {
      linked?.dispose();
      source.dispose();
    }
  }

  didOpen(document: { uri: string; languageId: string; version: number; text: string }) {
    this.notify('textDocument/didOpen', { textDocument: document });
  }

  didChange(
    uri: string,
    version: number,
    contentChanges: Array<{ range?: any; rangeLength?: number; text: string }>,
  ) {
    this.notify('textDocument/didChange', {
      textDocument: { uri, version },
      contentChanges,
    });
  }

  didClose(uri: string) {
    this.notify('textDocument/didClose', { textDocument: { uri } });
  }

  didSave(uri: string) {
    this.notify('textDocument/didSave', { textDocument: { uri } });
  }
}
