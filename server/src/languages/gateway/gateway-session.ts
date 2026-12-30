import { existsSync } from 'fs';
import * as path from 'path';
import type { WebSocket } from 'ws';
import { Logger } from '@nestjs/common';
import { createConnection, type Connection } from 'vscode-languageserver/node';
import type {
  CancellationToken,
  Diagnostic,
  InitializeParams,
  InitializeResult,
  ServerCapabilities,
  WorkspaceEdit,
} from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import {
  CUSTOM_NOTIFICATIONS,
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
  detectLanguage,
} from '@dev-brain/language-core';
import type {
  LanguageRegistrySnapshot,
  ProjectSettings,
  TreeSitterDescriptor,
} from '@dev-brain/language-core';
import type { Project } from '../../entities/project.entity';
import type { JwtUser } from '../../auth/jwt-user';
import { DocumentStore } from '../documents/document-store';
import type { LanguagePackLoader, LoadedLanguagePack } from '../registry/language-pack.loader';
import type { ProjectSettingsService } from '../registry/project-settings.service';
import type { LanguageRegistryService } from '../registry/language-registry.service';
import type { WorkspaceFilesService, WatchedFileEvent } from '../workspace/workspace-files.service';
import { ProviderRegistry } from '../providers/provider-registry';
import { DocsIndex } from '../providers/docs.provider';
import type { LanguageProvider, ProviderContext } from '../providers/provider.types';
import type { ProviderStatusEntry, ProviderStatusService } from '../providers/provider-status.service';
import { WsMessageReader, WsMessageWriter } from './ws-jsonrpc-transport';
import type { LanguageSessionRegistry } from './language-session-registry.service';

export interface GatewaySessionDeps {
  project: Project;
  user: JwtUser;
  registry: LanguageRegistryService;
  loader: LanguagePackLoader;
  settings: ProjectSettingsService;
  workspaceFiles: WorkspaceFilesService;
  statuses: ProviderStatusService;
  sessions: LanguageSessionRegistry;
  logger: Logger;
}

const RESOLVE_METHODS = new Set([
  'completionItem/resolve',
  'codeAction/resolve',
  'codeLens/resolve',
  'inlayHint/resolve',
  'documentLink/resolve',
]);

/** Секции настроек, влияющие на языковых провайдеров и реестр языков. */
function pickLanguageSettings(settings: ProjectSettings) {
  return {
    files: settings.files,
    languages: settings.languages,
    json: settings.json,
    markdown: settings.markdown,
    typescript: settings.typescript,
  };
}

function gatewayCapabilities(): ServerCapabilities {
  return {
    positionEncoding: 'utf-16',
    textDocumentSync: {
      openClose: true,
      change: 2,
      save: { includeText: false },
    },
    completionProvider: {
      triggerCharacters: ['.', '/', '"', "'", '`', '<', '@', '#', '$', ' ', ':', ',', '(', '['],
      resolveProvider: true,
    },
    hoverProvider: true,
    signatureHelpProvider: {
      triggerCharacters: ['(', ',', '<'],
      retriggerCharacters: [')'],
    },
    declarationProvider: true,
    definitionProvider: true,
    typeDefinitionProvider: true,
    implementationProvider: true,
    referencesProvider: true,
    documentHighlightProvider: true,
    renameProvider: { prepareProvider: true },
    codeActionProvider: {
      codeActionKinds: [
        'quickfix',
        'refactor',
        'refactor.extract',
        'refactor.inline',
        'refactor.rewrite',
        'source',
        'source.organizeImports',
        'source.fixAll',
      ],
      resolveProvider: true,
    },
    codeLensProvider: { resolveProvider: true },
    documentFormattingProvider: true,
    documentRangeFormattingProvider: true,
    documentOnTypeFormattingProvider: {
      firstTriggerCharacter: ';',
      moreTriggerCharacter: ['}', '\n', '.', ','],
    },
    semanticTokensProvider: {
      legend: {
        tokenTypes: [...SEMANTIC_TOKEN_TYPES],
        tokenModifiers: [...SEMANTIC_TOKEN_MODIFIERS],
      },
      full: true,
      range: true,
    },
    inlayHintProvider: { resolveProvider: true },
    foldingRangeProvider: true,
    selectionRangeProvider: true,
    linkedEditingRangeProvider: true,
    documentSymbolProvider: true,
    workspaceSymbolProvider: true,
    documentLinkProvider: { resolveProvider: true },
    callHierarchyProvider: true,
    typeHierarchyProvider: true,
    executeCommandProvider: { commands: [] },
    workspace: {
      workspaceFolders: { supported: true, changeNotifications: true },
    },
  };
}

/**
 * Один LSP-шлюз на WebSocket-соединение и проект.
 * Маршрутизирует запросы по languageId документа в цепочку провайдеров,
 * агрегирует диагностики/workspace-ответы, зеркалит документы и файловые события.
 */
export class GatewaySession {
  private readonly id = Math.random().toString(36).slice(2, 8);
  private readonly documents = new DocumentStore();
  private readonly diagnostics = new Map<string, Map<string, { diagnostics: Diagnostic[]; version?: number }>>();
  private connection: Connection | null = null;
  private providerRegistry: ProviderRegistry | null = null;
  private snapshot: LanguageRegistrySnapshot | null = null;
  private currentSettings: ProjectSettings = {};
  private docsIndex!: DocsIndex;
  private watcherUnsubscribe: (() => void) | null = null;
  private statusUnsubscribe: (() => void) | null = null;
  private registryUnsubscribe: (() => void) | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private disposed = false;
  private prepared: Promise<void> | null = null;

  constructor(
    private readonly socket: WebSocket,
    private readonly deps: GatewaySessionDeps,
  ) {
    const projectPath = deps.project.path;
    const ctx: ProviderContext = {
      projectId: deps.project.id,
      projectPath,
      rootUri: URI.file(projectPath).toString(),
      documents: this.documents,
      settings: () => this.currentSettings,
      getSettings: async () => {
        this.currentSettings = await deps.settings.getEffective(projectPath);
        return this.currentSettings;
      },
      resolvePackFile: (packId, assetPath) => deps.loader.resolvePackFile(packId, assetPath),
      dataDir: deps.loader.getDataDir(),
      listProjectFiles: (extensions) => deps.workspaceFiles.listFiles(projectPath, extensions),
      publishDiagnostics: (uri, diagnostics, version, providerKey) =>
        this.publishDiagnostics(uri, diagnostics, version, providerKey ?? 'gateway'),
      setStatus: (packId, providerId, status, message, languageIds) => {
        deps.statuses.set({
          projectId: deps.project.id,
          packId,
          providerId,
          status,
          message,
          languageIds: languageIds ?? [],
        });
      },
      applyWorkspaceEdit: (edit) => this.forwardApplyEdit(edit),
      showDocument: async (params) => {
        this.notifyClient('window/showDocument', params);
        return { success: true };
      },
      notifyClient: (method, params) => this.notifyClient(method, params),
      log: (level, message, data) => this.log(level, message, data),
    };
    this.ctx = ctx;
    this.docsIndex = new DocsIndex(ctx);
    deps.sessions.register(deps.project.id, this);
    this.start();
  }

  /** Используется AI-сервисом: есть ли документ в зеркале этой сессии. */
  hasDocument(uri: string): boolean {
    return this.documents.has(uri);
  }

  getDiagnosticsSnapshot(uri?: string): Array<{ uri: string; diagnostics: Diagnostic[]; version?: number }> {
    const result: Array<{ uri: string; diagnostics: Diagnostic[]; version?: number }> = [];
    const append = (targetUri: string, byProvider: Map<string, { diagnostics: Diagnostic[]; version?: number }>) => {
      const diagnostics: Diagnostic[] = [];
      let version: number | undefined;
      for (const entry of byProvider.values()) {
        diagnostics.push(...entry.diagnostics);
        if (entry.version !== undefined) version = entry.version;
      }
      if (diagnostics.length > 0) result.push({ uri: targetUri, diagnostics, ...(version !== undefined ? { version } : {}) });
    };
    if (uri) {
      const byProvider = this.diagnostics.get(uri);
      if (byProvider) append(uri, byProvider);
      return result;
    }
    for (const [targetUri, byProvider] of this.diagnostics) {
      append(targetUri, byProvider);
    }
    return result;
  }

  async requestAsIntelligence(method: string, params: any): Promise<any> {
    const { CancellationToken } = require('vscode-jsonrpc/node');
    return this.handleRequest(method, params, CancellationToken.None);
  }

  private readonly ctx: ProviderContext;

  private log(level: string, message: string, data?: unknown) {
    const suffix = data === undefined ? '' : ` ${safeJson(data)}`;
    const text = `[languages:${this.id}] ${message}${suffix}`;
    switch (level) {
      case 'error':
        this.deps.logger.error(text);
        break;
      case 'warn':
        this.deps.logger.warn(text);
        break;
      case 'debug':
      case 'trace':
        this.deps.logger.debug(text);
        break;
      default:
        this.deps.logger.log(text);
    }
  }

  private notifyClient(method: string, params: any) {
    if (!this.connection || this.disposed) return;
    try {
      this.connection.sendNotification(method, params);
    } catch {
      // соединение могло закрыться
    }
  }

  private start() {
    const reader = new WsMessageReader(this.socket);
    const writer = new WsMessageWriter(this.socket);
    const connection = createConnection(reader, writer);
    this.connection = connection;

    connection.onInitialize(async (params: InitializeParams): Promise<InitializeResult> => {
      this.log('info', `initialize от ${this.deps.user.username}: проект ${this.deps.project.name}`);
      void params;
      await this.prepare();
      return {
        capabilities: gatewayCapabilities(),
        serverInfo: { name: 'dev-brain-language-gateway', version: '1.0.0' },
      };
    });
    connection.onInitialized(() => {
      this.startWatching();
      this.prewarm();
      // Отдаём клиенту текущие статусы провайдеров, включая missing/starting.
      for (const entry of this.deps.statuses.listForProject(this.deps.project.id)) {
        this.notifyClient(CUSTOM_NOTIFICATIONS.languageStatus, {
          projectId: entry.projectId,
          packId: entry.packId,
          providerId: entry.providerId,
          status: entry.status,
          message: entry.message,
          languageIds: entry.languageIds,
          updatedAt: entry.updatedAt,
        });
      }
    });
    connection.onShutdown(() => {
      this.log('info', 'shutdown');
    });
    connection.onExit(() => {
      this.dispose();
    });
    connection.onDidOpenTextDocument((params) => this.handleDidOpen(params));
    connection.onDidChangeTextDocument((params) => this.handleDidChange(params));
    connection.onDidCloseTextDocument((params) => this.handleDidClose(params));
    connection.onDidSaveTextDocument((params) => {
      for (const provider of this.getAllActiveProviders()) {
        void provider.notify('textDocument/didSave', params).catch(() => undefined);
      }
    });
    connection.onNotification('textDocument/willSave', () => undefined);
    connection.onNotification('workspace/didChangeConfiguration', () => {
      void this.reloadSettings(true);
    });
    connection.onRequest(async (method: string, params: any, token: CancellationToken) => {
      const level = this.currentSettings.languages?.logLevel;
      if (level === 'debug' || level === 'trace') {
        this.log('debug', `→ request ${method}`, level === 'trace' ? params : undefined);
      }
      try {
        return await this.handleRequest(method, params, token);
      } catch (error) {
        this.log('warn', `Запрос ${method} завершился ошибкой: ${String(error)}`);
        return null;
      }
    });
    connection.listen();
    this.socket.on('close', () => this.dispose());
    this.socket.on('error', () => this.dispose());
  }

  private async prepare(): Promise<void> {
    if (this.prepared) return this.prepared;
    this.prepared = (async () => {
      const projectPath = this.deps.project.path;
      this.currentSettings = await this.deps.settings.getEffective(projectPath);
      this.snapshot = await this.deps.registry.getSnapshotWithSettings(
        this.currentSettings,
        this.deps.project.id,
      );
      const packs: LoadedLanguagePack[] = await this.deps.loader.getPacks();
      this.providerRegistry = new ProviderRegistry(this.ctx, this.snapshot, packs);
      this.statusUnsubscribe = this.deps.statuses.subscribe(this.deps.project.id, (entry) => {
        this.notifyClient(CUSTOM_NOTIFICATIONS.languageStatus, {
          projectId: entry.projectId,
          packId: entry.packId,
          providerId: entry.providerId,
          status: entry.status,
          message: entry.message,
          languageIds: entry.languageIds,
          updatedAt: entry.updatedAt,
        });
      });
      this.registryUnsubscribe = this.deps.registry.onDidChange(({ version }) => {
        this.notifyClient(CUSTOM_NOTIFICATIONS.registryChanged, {
          projectId: this.deps.project.id,
          version,
          reason: 'registry',
        });
      });
    })();
    return this.prepared;
  }

  private startWatching() {
    if (this.watcherUnsubscribe) return;
    this.watcherUnsubscribe = this.deps.workspaceFiles.subscribe(
      this.deps.project.id,
      this.deps.project.path,
      (events) => {
        void this.handleWatchedFiles(events).catch((error) =>
          this.log('warn', `Ошибка обработки файловых событий: ${String(error)}`),
        );
      },
    );
  }

  private async handleWatchedFiles(events: WatchedFileEvent[]) {
    if (this.disposed || events.length === 0) return;
    const isSettingsEvent = (event: WatchedFileEvent) =>
      event.relativePath === '.dev-brain/settings.json' ||
      event.relativePath === '.ai-ide/settings.json';
    const settingsEvents = events.filter(isSettingsEvent);
    const regularEvents = events.filter((event) => !isSettingsEvent(event));
    if (settingsEvents.length > 0) {
      await this.reloadSettings(false);
      this.notifyClient(CUSTOM_NOTIFICATIONS.settingsChanged, {
        projectId: this.deps.project.id,
        settings: this.currentSettings,
      });
    }
    if (regularEvents.length === 0) return;
    this.docsIndex.invalidate();
    this.providerRegistry?.notifyWatchedFiles(
      regularEvents.map((event) => ({ uri: event.uri, type: event.type })),
    );
    this.notifyClient(CUSTOM_NOTIFICATIONS.fileChanged, {
      projectId: this.deps.project.id,
      changes: regularEvents.map((event) => ({
        uri: event.uri,
        relativePath: event.relativePath,
        type: event.type,
      })),
    });
  }

  private async reloadSettings(notifyRegistry: boolean) {
    const previous = this.currentSettings;
    this.currentSettings = await this.deps.settings.getEffective(this.deps.project.path);
    const languageChanged =
      JSON.stringify(pickLanguageSettings(previous)) !==
      JSON.stringify(pickLanguageSettings(this.currentSettings));
    if (languageChanged) {
      this.providerRegistry?.notifyConfigurationChanged(this.currentSettings);
    }
    if (notifyRegistry || languageChanged) {
      this.snapshot = await this.deps.registry.getSnapshotWithSettings(
        this.currentSettings,
        this.deps.project.id,
      );
      this.deps.registry.bumpVersion();
    }
  }

  private prewarm() {
    if (this.currentSettings.languages?.prewarmTypeScript === false) return;
    const root = this.deps.project.path;
    const hasTsConfig =
      existsSync(path.join(root, 'tsconfig.json')) || existsSync(path.join(root, 'jsconfig.json'));
    if (!hasTsConfig) return;
    if (!this.snapshot?.languages.some((language) => language.id === 'typescript')) return;
    this.providerRegistry?.prewarm('typescript');
  }

  private effectiveLanguageId(uri: string, declaredLanguageId: string, text: string): string {
    const snapshot = this.snapshot;
    if (!snapshot) return declaredLanguageId || 'plaintext';
    if (snapshot.languages.some((language) => language.id === declaredLanguageId)) {
      return declaredLanguageId;
    }
    let filePath = uri;
    try {
      filePath = URI.parse(uri).fsPath;
    } catch {
      // оставляем как есть
    }
    const detected = detectLanguage(snapshot, {
      path: filePath,
      firstLine: text.split(/\r?\n/, 1)[0],
      settings: this.currentSettings,
    });
    return detected.languageId ?? (declaredLanguageId || 'plaintext');
  }

  private handleDidOpen(params: any) {
    const incoming = params?.textDocument;
    if (!incoming?.uri) return;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const languageId = this.effectiveLanguageId(
      incoming.uri,
      incoming.languageId,
      incoming.text ?? '',
    );
    const document = this.documents.open(
      incoming.uri,
      languageId,
      Number(incoming.version ?? 0),
      incoming.text ?? '',
    );
    this.providerRegistry?.activateLanguage(languageId);
    for (const provider of this.providerRegistry?.getChain(languageId) ?? []) {
      this.dispatchOpen(provider, document);
    }
  }

  private dispatchOpen(provider: LanguageProvider, document: import('vscode-languageserver-textdocument').TextDocument) {
    if (provider.kind === 'external') {
      if (provider.isInitialized()) {
        provider.didOpen?.(document);
      } else {
        void provider.initialize().catch((error) => {
          this.log('error', `Не удалось запустить ${provider.providerKey}: ${String(error)}`);
        });
      }
      return;
    }
    void provider
      .initialize()
      .then(() => {
        if (provider.isInitialized()) provider.didOpen?.(document);
      })
      .catch((error) => {
        this.log('warn', `${provider.providerKey}: ${String(error)}`);
      });
  }

  private handleDidChange(params: any) {
    const uri = params?.textDocument?.uri;
    if (!uri) return;
    const version = Number(params?.textDocument?.version ?? 0);
    const changes = Array.isArray(params?.contentChanges) ? params.contentChanges : [];
    const updated = this.documents.change(uri, version, changes);
    if (!updated) return;
    const languageId = updated.languageId;
    for (const provider of this.providerRegistry?.getChain(languageId) ?? []) {
      try {
        provider.didChange?.({ uri, version, changes });
      } catch (error) {
        this.log('warn', `${provider.providerKey} didChange: ${String(error)}`);
      }
    }
  }

  private handleDidClose(params: any) {
    const uri = params?.textDocument?.uri;
    if (!uri) return;
    const languageId = this.documents.getLanguageId(uri);
    this.documents.close(uri);
    for (const provider of this.providerRegistry?.getChain(languageId) ?? []) {
      try {
        provider.didClose?.(uri);
      } catch {
        // игнорируем
      }
    }
    this.diagnostics.delete(uri);
    this.connection?.sendNotification('textDocument/publishDiagnostics', {
      uri,
      diagnostics: [],
    });
    this.scheduleIdleShutdownIfEmpty();
  }

  /** Idle-shutdown: если в сессии нет открытых документов, гасим серверы через минуту. */
  private scheduleIdleShutdownIfEmpty() {
    if (this.idleTimer || this.documents.list().length > 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.disposed || this.documents.list().length > 0) return;
      for (const provider of this.getAllActiveProviders()) {
        if (provider.status === 'ready' || provider.status === 'starting') {
          void provider.shutdown().catch(() => undefined);
        }
      }
      this.log('info', 'Все документы закрыты — языковые провайдеры остановлены (idle-shutdown)');
    }, 60000);
  }

  private publishDiagnostics(
    uri: string,
    diagnostics: Diagnostic[],
    version?: number,
    providerKey = 'gateway',
  ) {
    let byProvider = this.diagnostics.get(uri);
    if (!byProvider) {
      byProvider = new Map();
      this.diagnostics.set(uri, byProvider);
    }
    if (!diagnostics || diagnostics.length === 0) {
      byProvider.delete(providerKey);
    } else {
      byProvider.set(providerKey, { diagnostics, version });
    }
    const merged: Diagnostic[] = [];
    for (const entry of byProvider.values()) {
      merged.push(...entry.diagnostics);
    }
    if (byProvider.size === 0) this.diagnostics.delete(uri);
    if (!this.connection || this.disposed) return;
    this.connection.sendNotification('textDocument/publishDiagnostics', {
      uri,
      diagnostics: merged,
      ...(version !== undefined ? { version } : {}),
    });
  }

  private getAllActiveProviders(): LanguageProvider[] {
    return this.providerRegistry?.getProviders() ?? [];
  }

  private async forwardApplyEdit(edit: WorkspaceEdit): Promise<{ applied: boolean; failureReason?: string }> {
    if (!this.connection) return { applied: false, failureReason: 'Шлюз не подключён' };
    try {
      const response = await Promise.race([
        this.connection.sendRequest('workspace/applyEdit', { edit }),
        new Promise<{ applied: boolean; failureReason?: string }>((resolve) =>
          setTimeout(() => resolve({ applied: false, failureReason: 'Таймаут применения правок' }), 15000),
        ),
      ]);
      const result = response as any;
      if (result && typeof result.applied === 'boolean') return result;
      return { applied: false, failureReason: 'Клиент не подтвердил применение правок' };
    } catch (error) {
      return {
        applied: false,
        failureReason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private wordAt(uri: string, position: { line: number; character: number }): string | null {
    const document = this.documents.get(uri);
    if (!document) return null;
    const text = document.getText();
    const offset = document.offsetAt(position);
    if (offset < 0 || offset > text.length) return null;
    const isWordChar = (ch: string) => /[\p{L}\p{N}_$]/u.test(ch);
    let start = offset;
    let end = offset;
    while (start > 0 && isWordChar(text[start - 1])) start -= 1;
    while (end < text.length && isWordChar(text[end])) end += 1;
    if (end <= start) return null;
    return text.slice(start, end);
  }

  private async handleRequest(method: string, params: any, token: CancellationToken): Promise<any> {
    await this.prepare();
    switch (method) {
      case 'dev-brain/refreshRegistry': {
        const snapshot = await this.deps.registry.reload();
        this.snapshot = await this.deps.registry.getSnapshotWithSettings(
          this.currentSettings,
          this.deps.project.id,
        );
        this.notifyClient(CUSTOM_NOTIFICATIONS.registryChanged, {
          projectId: this.deps.project.id,
          version: this.snapshot.version,
          reason: 'reload',
        });
        return { version: this.snapshot.version, packs: snapshot.packs.length };
      }
      case 'workspace/symbol':
        return this.handleWorkspaceSymbol(params, token);
      case 'workspace/executeCommand':
        return this.handleExecuteCommand(params, token);
      default:
        break;
    }
    if (RESOLVE_METHODS.has(method)) {
      return this.handleResolveRequest(method, params, token);
    }
    return this.handleDocumentRequest(method, params, token);
  }

  private async routeDocumentRequest(
    method: string,
    params: any,
    token: CancellationToken,
  ): Promise<{ provider: LanguageProvider; result: any } | null> {
    const uri =
      typeof params?.textDocument?.uri === 'string'
        ? params.textDocument.uri
        : typeof params?.uri === 'string'
          ? params.uri
          : null;
    if (!uri) return null;
    const languageId = this.documents.getLanguageId(uri) ?? null;
    const chain = this.providerRegistry?.getChain(languageId) ?? [];
    for (const provider of chain) {
      if (!provider.supports(method)) continue;
      try {
        if (!provider.isInitialized()) {
          await provider.initialize();
        }
        if (!provider.isInitialized() || !provider.supports(method)) continue;
        const result = await provider.request(method, params, token);
        if (result === null || result === undefined) continue;
        if (Array.isArray(result) && result.length === 0 && method !== 'textDocument/selectionRange') {
          continue;
        }
        return { provider, result };
      } catch (error) {
        this.log('warn', `${provider.providerKey} ${method}: ${String(error)}`);
      }
    }
    return null;
  }

  private tagResult(method: string, result: any, providerKey: string) {
    if (!result) return result;
    const tag = (item: any) => {
      if (item && typeof item === 'object') item._providerKey = providerKey;
    };
    if (
      method === 'textDocument/completion' ||
      method === 'textDocument/codeAction' ||
      method === 'textDocument/codeLens' ||
      method === 'textDocument/inlayHint' ||
      method === 'textDocument/documentLink'
    ) {
      if (Array.isArray(result)) result.forEach(tag);
      else if (Array.isArray(result.items)) result.items.forEach(tag);
    }
    return result;
  }

  private async handleDocumentRequest(method: string, params: any, token: CancellationToken) {
    const routed = await this.routeDocumentRequest(method, params, token);
    let result = routed?.result ?? null;
    if (routed) {
      result = this.tagResult(method, result, routed.provider.providerKey);
    }
    if (method === 'textDocument/hover') {
      const uri = params?.textDocument?.uri;
      if (uri && params?.position) {
        const word = this.wordAt(uri, params.position);
        if (word) {
          try {
            result = (await this.docsIndex.augmentHover(word, result)) ?? result;
          } catch {
            // docs-провайдер не должен ломать hover
          }
        }
      }
      return result ?? null;
    }
    if (method === 'textDocument/completion' && result) {
      try {
        result = await this.docsIndex.augmentCompletion(result);
      } catch {
        // игнорируем
      }
    }
    if (method === 'textDocument/documentLink' && Array.isArray(result)) {
      return result;
    }
    return result ?? null;
  }

  private providerByKey(key: string): LanguageProvider | null {
    if (!key) return null;
    for (const provider of this.getAllActiveProviders()) {
      if (provider.providerKey === key) return provider;
    }
    const [packId, ...rest] = key.split(':');
    return this.providerRegistry?.getProvider(packId, rest.join(':')) ?? null;
  }

  private async handleResolveRequest(method: string, params: any, token: CancellationToken) {
    if (!params || typeof params !== 'object') return params ?? null;
    const payload = Array.isArray(params) ? params[0] : params;
    const key =
      payload?._providerKey ??
      (Array.isArray(payload) ? undefined : params._providerKey) ??
      undefined;
    if (!key) return params;
    const provider = this.providerByKey(String(key));
    if (!provider) return params;
    if (!provider.supports(method)) return params;
    const { _providerKey, ...clean } = payload;
    try {
      if (!provider.isInitialized()) await provider.initialize();
      if (!provider.isInitialized()) return params;
      const resolved = await provider.request(method, clean, token);
      if (!resolved) return params;
      if (method === 'completionItem/resolve' || method === 'codeAction/resolve' || method === 'codeLens/resolve' || method === 'inlayHint/resolve') {
        return this.tagResult(method, resolved, provider.providerKey);
      }
      return resolved;
    } catch (error) {
      this.log('warn', `${provider.providerKey} ${method}: ${String(error)}`);
      return params;
    }
  }

  private async handleWorkspaceSymbol(params: any, token: CancellationToken) {
    const providers = new Set<LanguageProvider>();
    for (const provider of this.getAllActiveProviders()) {
      if (provider.supports('workspace/symbol')) providers.add(provider);
    }
    const merged: any[] = [];
    const seen = new Set<string>();
    for (const provider of providers) {
      try {
        if (!provider.isInitialized()) await provider.initialize();
        if (!provider.isInitialized() || !provider.supports('workspace/symbol')) continue;
        const result = await provider.request('workspace/symbol', params, token);
        if (!Array.isArray(result)) continue;
        for (const symbol of result) {
          const location = symbol?.location;
          const key = `${symbol?.name}|${location?.uri}|${JSON.stringify(location?.range ?? null)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push(symbol);
          if (merged.length >= 500) break;
        }
      } catch (error) {
        this.log('warn', `workspace/symbol ${provider.providerKey}: ${String(error)}`);
      }
      if (merged.length >= 500) break;
    }
    return merged;
  }

  private async handleExecuteCommand(params: any, token: CancellationToken) {
    for (const provider of this.getAllActiveProviders()) {
      if (!provider.isInitialized()) continue;
      try {
        const result = await provider.request('workspace/executeCommand', params, token);
        if (result !== null && result !== undefined) return result;
      } catch {
        // пробуем следующий провайдер
      }
    }
    return null;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.deps.sessions.unregister(this.deps.project.id, this);
    this.watcherUnsubscribe?.();
    this.watcherUnsubscribe = null;
    this.statusUnsubscribe?.();
    this.statusUnsubscribe = null;
    this.registryUnsubscribe?.();
    this.registryUnsubscribe = null;
    const registry = this.providerRegistry;
    this.providerRegistry = null;
    if (registry) void registry.shutdown().catch(() => undefined);
    this.documents.clear();
    this.diagnostics.clear();
    try {
      this.connection?.dispose();
    } catch {
      // игнорируем
    }
    this.connection = null;
    try {
      if (this.socket.readyState === this.socket.OPEN || this.socket.readyState === this.socket.CONNECTING) {
        this.socket.close();
      }
    } catch {
      // игнорируем
    }
    this.log('info', 'Сессия закрыта');
  }
}

function safeJson(value: unknown) {
  try {
    const text = JSON.stringify(value);
    return text.length > 500 ? `${text.slice(0, 500)}…` : text;
  } catch {
    return String(value);
  }
}
