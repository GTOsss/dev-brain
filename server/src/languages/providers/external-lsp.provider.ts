import { spawn, type ChildProcess } from 'child_process';
import * as path from 'path';
import { existsSync } from 'fs';
import {
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
  CancellationTokenSource,
  type CancellationToken,
  type MessageConnection,
} from 'vscode-jsonrpc/node';
import {
  remapSemanticTokens,
  SEMANTIC_TOKEN_MODIFIERS,
  SEMANTIC_TOKEN_TYPES,
} from '@dev-brain/language-core';
import type {
  Diagnostic,
  InitializeResult,
  ServerCapabilities,
  WorkspaceEdit,
} from 'vscode-languageserver-protocol';
import type { ProjectSettings, ServerManifest } from '@dev-brain/language-core';
import type { ProviderStatusValue } from './provider-status.service';
import type { LanguageProvider, ProviderContext } from './provider.types';
import type { TextDocument } from 'vscode-languageserver-textdocument';

interface SemanticLegend {
  tokenTypes: string[];
  tokenModifiers: string[];
}

const RESTART_BACKOFF_MS = [500, 1500, 4000, 10000, 20000];
const REQUEST_TIMEOUT_MS = 30000;

function deepMerge<T extends Record<string, unknown>>(base: T, patch: Record<string, unknown>): T {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const previous = result[key];
    if (
      previous &&
      typeof previous === 'object' &&
      !Array.isArray(previous) &&
      value &&
      typeof value === 'object' &&
      !Array.isArray(value)
    ) {
      result[key] = deepMerge(previous as Record<string, unknown>, value as Record<string, unknown>);
    } else {
      result[key] = value;
    }
  }
  return result as T;
}

function buildClientCapabilities() {
  const symbolKinds = [
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
  ];
  const completionItemKinds = [
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25,
  ];
  return {
    workspace: {
      configuration: true,
      workspaceFolders: true,
      applyEdit: true,
      workspaceEdit: {
        documentChanges: true,
        resourceOperations: ['create', 'rename', 'delete'],
        failureHandling: 'abort',
        normalizesLineEndings: true,
      },
      didChangeConfiguration: { dynamicRegistration: true },
      didChangeWatchedFiles: { dynamicRegistration: true, relativePatternSupport: true },
      symbol: { symbolKind: { valueSet: symbolKinds }, tagSupport: { valueSet: [1] } },
      inlayHint: { refreshSupport: true },
      semanticTokens: { refreshSupport: true },
      codeLens: { refreshSupport: true },
      diagnostics: { refreshSupport: true },
      fileOperations: {
        willCreateFiles: { support: true },
        didCreateFiles: { support: true },
        willRenameFiles: { support: true },
        didRenameFiles: { support: true },
        willDeleteFiles: { support: true },
        didDeleteFiles: { support: true },
      },
    },
    textDocument: {
      synchronization: {
        dynamicRegistration: false,
        willSave: true,
        willSaveWaitUntil: true,
        didSave: true,
      },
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
        completionItemKind: { valueSet: completionItemKinds },
        itemDefaults: ['commitCharacters', 'editRange', 'insertTextFormat', 'insertTextMode', 'data'],
      },
      hover: { dynamicRegistration: false, contentFormat: ['markdown', 'plaintext'] },
      signatureHelp: {
        dynamicRegistration: false,
        signatureInformation: {
          documentationFormat: ['markdown', 'plaintext'],
          parameterInformation: { labelOffsetSupport: true },
          activeParameterSupport: true,
        },
        contextSupport: true,
      },
      definition: { dynamicRegistration: false, linkSupport: true },
      declaration: { dynamicRegistration: false, linkSupport: true },
      typeDefinition: { dynamicRegistration: false, linkSupport: true },
      implementation: { dynamicRegistration: false, linkSupport: true },
      references: { dynamicRegistration: false },
      documentHighlight: { dynamicRegistration: false },
      rename: { dynamicRegistration: false, prepareSupport: true, honorsChangeAnnotations: false },
      codeAction: {
        dynamicRegistration: false,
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
        honorsChangeAnnotations: false,
      },
      formatting: { dynamicRegistration: false },
      rangeFormatting: { dynamicRegistration: false },
      onTypeFormatting: { dynamicRegistration: false },
      semanticTokens: {
        dynamicRegistration: false,
        requests: { range: true, full: { delta: true } },
        tokenTypes: [...SEMANTIC_TOKEN_TYPES],
        tokenModifiers: [...SEMANTIC_TOKEN_MODIFIERS],
        formats: ['relative'],
        overlappingTokenSupport: true,
        multilineTokenSupport: true,
      },
      inlayHint: {
        dynamicRegistration: false,
        resolveSupport: { properties: ['tooltip', 'textEdits', 'label.tooltip', 'label.command'] },
      },
      foldingRange: { dynamicRegistration: false, rangeLimit: 5000, lineFoldingOnly: true },
      documentSymbol: {
        dynamicRegistration: false,
        hierarchicalDocumentSymbolSupport: true,
        symbolKind: { valueSet: symbolKinds },
        tagSupport: { valueSet: [1] },
        labelSupport: true,
      },
      codeLens: { dynamicRegistration: false },
      documentLink: { dynamicRegistration: false, tooltipSupport: true },
      selectionRange: { dynamicRegistration: false },
      linkedEditingRange: { dynamicRegistration: false },
      callHierarchy: { dynamicRegistration: false },
      typeHierarchy: { dynamicRegistration: false },
      diagnostic: { dynamicRegistration: false, relatedDocumentSupport: true },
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
 * Внешний LSP-сервер (дочерний процесс, stdio, Content-Length через vscode-jsonrpc).
 * Поддерживает ленивый старт, перезапуск с backoff, workspace/configuration,
 * applyEdit, регистрацию watcher'ов, ремап semantic tokens в каноническую легенду.
 */
export class ExternalLspProvider implements LanguageProvider {
  readonly kind = 'external' as const;
  readonly id: string;
  readonly packId: string;
  readonly providerKey: string;
  readonly languageIds: string[];
  status: ProviderStatusValue = 'stopped';
  statusMessage?: string;
  capabilities: ServerCapabilities = {};
  serverCapabilities: ServerCapabilities = {};

  private process: ChildProcess | null = null;
  private connection: MessageConnection | null = null;
  private initialized = false;
  private initializing: Promise<void> | null = null;
  private shuttingDown = false;
  private restartAttempt = 0;
  private restartTimer: NodeJS.Timeout | null = null;
  private legend: SemanticLegend | null = null;
  private watchedGlobs = new Set<string>();
  private documentVersions = new Map<string, number>();
  private startedAt = 0;

  constructor(
    private readonly ctx: ProviderContext,
    packId: string,
    private readonly server: ServerManifest,
    languageIds: string[],
  ) {
    this.id = server.id;
    this.packId = packId;
    this.providerKey = `${packId}:${server.id}`;
    this.languageIds = languageIds;
  }

  isInitialized() {
    return this.initialized;
  }

  private setStatus(status: ProviderStatusValue, message?: string) {
    this.status = status;
    this.statusMessage = message;
    this.ctx.setStatus(this.packId, this.id, status, message, this.languageIds);
  }

  private resolveCommand(): { command: string; args: string[] } {
    const override = this.ctx.settings().languages?.servers?.[this.id];
    if (this.server.modulePath) {
      let moduleFile: string | null = null;
      try {
        moduleFile = require.resolve(this.server.modulePath);
      } catch {
        moduleFile = null;
      }
      if (!moduleFile) {
        const workspaceRoot = path.resolve(this.ctx.projectPath);
        const candidates = [
          path.join(workspaceRoot, 'node_modules', this.server.modulePath),
          path.join(process.cwd(), 'node_modules', this.server.modulePath),
          path.join(process.cwd(), '..', 'node_modules', this.server.modulePath),
        ];
        moduleFile = candidates.find((candidate) => existsSync(candidate)) ?? null;
      }
      if (!moduleFile) {
        throw new Error(`Не найден модуль LSP-сервера ${this.server.modulePath}`);
      }
      const args = [moduleFile, ...(override?.args ?? this.server.args ?? [])];
      return { command: process.execPath, args };
    }
    const command = override?.path || this.server.command;
    const args = override?.args ?? this.server.args ?? [];
    return { command, args };
  }

  private commandExists(command: string): boolean {
    if (path.isAbsolute(command)) return existsSync(command);
    if (command === 'node' || command === 'node.exe') return true;
    const paths = (process.env.PATH || '').split(path.delimiter);
    const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
    for (const dir of paths) {
      for (const ext of exts) {
        if (dir && existsSync(path.join(dir, command + ext))) return true;
      }
    }
    return false;
  }

  /** Проверка наличия сервера до запуска (для матрицы возможностей). */
  checkAvailability(): { available: boolean; reason?: string } {
    try {
      const { command } = this.resolveCommand();
      if (!this.commandExists(command)) {
        return { available: false, reason: `Не найден исполняемый файл: ${command}` };
      }
      return { available: true };
    } catch (error) {
      return { available: false, reason: error instanceof Error ? error.message : String(error) };
    }
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    if (this.initializing) return this.initializing;
    this.initializing = this.startAndInitialize().finally(() => {
      this.initializing = null;
    });
    return this.initializing;
  }

  private async startAndInitialize() {
    this.shuttingDown = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    let command: string;
    let args: string[];
    try {
      const resolved = this.resolveCommand();
      command = resolved.command;
      args = resolved.args;
      if (!this.commandExists(command)) {
        this.setStatus('missing', `Не найден исполняемый файл: ${command}`);
        return;
      }
    } catch (error) {
      this.setStatus('missing', error instanceof Error ? error.message : String(error));
      return;
    }

    this.setStatus('starting', 'Запуск языкового сервера…');
    this.ctx.log('info', `Запуск LSP-сервера ${this.providerKey}: ${command} ${args.join(' ')}`);

    let child: ChildProcess;
    try {
      child = spawn(command, args, {
        cwd: this.ctx.projectPath,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, ...(this.server.env ?? {}) },
      });
    } catch (error) {
      this.setStatus('error', `Не удалось запустить сервер: ${String(error)}`);
      return;
    }
    this.process = child;
    this.startedAt = Date.now();

    // Когда дочерний процесс завершается, его stdio-пайпы могут эмитить
    // ECONNRESET/EPIPE. Без обработчика 'error' такое событие становится
    // unhandled и роняет весь сервер.
    child.stdin?.on('error', (error) => {
      this.ctx.log('debug', `[${this.providerKey}] ошибка stdin: ${String(error)}`);
    });
    child.stdout?.on('error', (error) => {
      this.ctx.log('debug', `[${this.providerKey}] ошибка stdout: ${String(error)}`);
    });
    child.stderr?.on('error', (error) => {
      this.ctx.log('debug', `[${this.providerKey}] ошибка stderr: ${String(error)}`);
    });

    const stderrBuffer: string[] = [];
    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderrBuffer.push(text);
      if (stderrBuffer.length > 20) stderrBuffer.shift();
      this.ctx.log('debug', `[${this.providerKey}] ${text.trimEnd()}`);
    });
    child.on('error', (error) => {
      this.ctx.log('error', `Ошибка процесса ${this.providerKey}: ${String(error)}`);
      this.setStatus('error', String(error));
    });
    child.on('exit', (code, signal) => {
      if (this.process !== child) return;
      this.ctx.log(
        code === 0 || this.shuttingDown ? 'info' : 'warn',
        `LSP-сервер ${this.providerKey} завершился (code=${code}, signal=${signal})`,
      );
      this.cleanupProcess();
      if (!this.shuttingDown) {
        this.setStatus('error', `Сервер завершился (код ${code ?? '—'})`);
        this.scheduleRestart();
      } else {
        this.setStatus('stopped');
      }
    });

    if (!child.stdout || !child.stdin) {
      this.setStatus('error', 'Нет stdio-каналов для LSP-сервера');
      return;
    }

    const reader = new StreamMessageReader(child.stdout);
    const writer = new StreamMessageWriter(child.stdin);
    const connection = createMessageConnection(reader, writer);
    this.connection = connection;

    connection.onError((error) => {
      this.ctx.log('warn', `[${this.providerKey}] ошибка соединения: ${String(error)}`);
    });
    connection.onClose(() => {
      this.ctx.log('debug', `[${this.providerKey}] соединение закрыто`);
    });

    this.registerServerHandlers(connection);

    connection.onNotification('textDocument/publishDiagnostics', (params: any) => {
      if (!params?.uri) return;
      const diagnostics = Array.isArray(params.diagnostics)
        ? (params.diagnostics as Diagnostic[])
        : [];
      this.ctx.publishDiagnostics(params.uri, diagnostics, params.version);
    });
    connection.onNotification('window/logMessage', (params: any) => {
      this.ctx.log('debug', `[${this.providerKey}] ${params?.message ?? ''}`);
    });
    connection.onNotification('window/showMessage', (params: any) => {
      this.ctx.log('info', `[${this.providerKey}] ${params?.message ?? ''}`);
      this.ctx.notifyClient('window/showMessage', params);
    });
    connection.onNotification('$/progress', (params: any) => {
      this.ctx.notifyClient('$/progress', params);
    });
    connection.onNotification('telemetry/event', () => undefined);

    connection.listen();

    const rootUri = this.ctx.rootUri;
    const rootPath = this.ctx.projectPath;
    const folder = { uri: rootUri, name: path.basename(rootPath) || 'workspace' };
    try {
      const result = await connection.sendRequest<InitializeResult>('initialize', {
        processId: process.pid,
        clientInfo: { name: 'Dev Brain', version: '0.1.0' },
        locale: 'ru',
        rootPath,
        rootUri,
        workspaceFolders: [folder],
        initializationOptions: this.server.initializationOptions,
        capabilities: buildClientCapabilities(),
        trace: 'off',
      });
      this.serverCapabilities = result?.capabilities ?? {};
      this.capabilities = this.serverCapabilities;
      const semantic = (this.serverCapabilities as any).semanticTokensProvider;
      if (semantic?.legend) {
        this.legend = {
          tokenTypes: semantic.legend.tokenTypes ?? [],
          tokenModifiers: semantic.legend.tokenModifiers ?? [],
        };
      }
    } catch (error) {
      this.setStatus('error', `Ошибка initialize: ${error instanceof Error ? error.message : String(error)}`);
      this.disposeConnection();
      try {
        child.kill();
      } catch {
        // процесс мог уже завершиться
      }
      this.scheduleRestart();
      return;
    }

    connection.sendNotification('initialized', {});
    this.initialized = true;
    this.restartAttempt = 0;
    this.setStatus('ready');

    // Повторно открываем все уже известные документы подходящих языков.
    for (const document of this.ctx.documents.list()) {
      if (!this.languageIds.includes(document.languageId)) continue;
      this.didOpen(document);
    }
    await this.pushConfiguration();
  }

  private registerServerHandlers(connection: MessageConnection) {
    connection.onRequest('workspace/configuration', async (params: any) => {
      const settings = await this.ctx.getSettings();
      const baseConfig = this.buildConfig(settings);
      const items = Array.isArray(params?.items) ? params.items : [];
      return items.map((item: any) => {
        const section = item?.section;
        if (!section) return baseConfig;
        const parts = String(section).split('.');
        let current: any = baseConfig;
        for (const part of parts) {
          if (current && typeof current === 'object') current = current[part];
          else return null;
        }
        return current ?? null;
      });
    });
    connection.onRequest('workspace/workspaceFolders', () => [
      { uri: this.ctx.rootUri, name: path.basename(this.ctx.projectPath) || 'workspace' },
    ]);
    connection.onRequest('workspace/applyEdit', async (params: any) => {
      const edit = params?.edit as WorkspaceEdit;
      if (!edit) return { applied: false, failureReason: 'Пустой workspace edit' };
      try {
        return await this.ctx.applyWorkspaceEdit(edit);
      } catch (error) {
        return {
          applied: false,
          failureReason: error instanceof Error ? error.message : String(error),
        };
      }
    });
    connection.onRequest('window/showDocument', async (params: any) => {
      if (this.ctx.showDocument) {
        try {
          return await this.ctx.showDocument(params);
        } catch {
          return { success: false };
        }
      }
      return { success: true };
    });
    connection.onRequest('window/showMessageRequest', async () => null);
    connection.onRequest('window/workDoneProgress/create', () => null);
    connection.onRequest('client/registerCapability', (params: any) => {
      for (const registration of params?.registrations ?? []) {
        if (registration?.method === 'workspace/didChangeWatchedFiles') {
          const watchers = registration.registerOptions?.watchers ?? [];
          for (const watcher of watchers) {
            const glob = watcher?.globPattern;
            if (typeof glob === 'string') this.watchedGlobs.add(glob);
            else if (glob?.pattern) this.watchedGlobs.add(String(glob.pattern));
          }
        }
      }
      return null;
    });
    connection.onRequest('client/unregisterCapability', (params: any) => {
      for (const unregistration of params?.unregisterations ?? params?.unregistrations ?? []) {
        if (unregistration?.method === 'workspace/didChangeWatchedFiles') {
          this.watchedGlobs.clear();
        }
      }
      return null;
    });
    connection.onRequest('workspace/semanticTokens/refresh', () => {
      this.ctx.notifyClient('workspace/semanticTokens/refresh', null);
      return null;
    });
    connection.onRequest('workspace/inlayHint/refresh', () => {
      this.ctx.notifyClient('workspace/inlayHint/refresh', null);
      return null;
    });
    connection.onRequest('workspace/codeLens/refresh', () => {
      this.ctx.notifyClient('workspace/codeLens/refresh', null);
      return null;
    });
    connection.onRequest('workspace/diagnostic/refresh', () => null);
    connection.onRequest('workspace/codeAction/refresh', () => null);
  }

  private resolveTsdk(settings: ProjectSettings): string | undefined {
    const configured = settings.typescript?.tsdk?.trim();
    if (configured) {
      if (path.isAbsolute(configured)) return configured;
      const relativeToRoot = path.resolve(this.ctx.projectPath, configured);
      if (existsSync(relativeToRoot)) return relativeToRoot;
      return configured;
    }
    const local = path.join(this.ctx.projectPath, 'node_modules', 'typescript', 'lib');
    if (existsSync(local)) return local;
    // Бандл-версия TypeScript, поставляемая с сервером (зависимость @dev-brain/server).
    try {
      const bundled = require.resolve('typescript/lib/tsserver.js');
      const bundledLib = path.dirname(bundled);
      if (existsSync(bundledLib)) return bundledLib;
    } catch {
      // остаётся версия TypeScript внутри @vtsls/language-server
    }
    return undefined;
  }

  private buildConfig(settings: ProjectSettings): Record<string, unknown> {
    const ts = settings.typescript ?? {};
    const mirrorKeys = [
      'preferences',
      'inlayHints',
      'suggest',
      'updateImportsOnFileMove',
      'format',
      'autoImportFileExcludePatterns',
      'implementationsCodeLens',
      'referencesCodeLens',
      'codeLens',
      'preferences',
      'tsserver',
      'experimental',
      'validate',
      'checkJs',
      'disableAutomaticTypeAcquisition',
      'enablePromptUseWorkspaceTsdk',
    ];
    const typescriptConfig: Record<string, unknown> = {};
    const javascriptConfig: Record<string, unknown> = {};
    const tsdk = this.resolveTsdk(settings);
    if (tsdk) {
      typescriptConfig.tsdk = tsdk;
      javascriptConfig.tsdk = tsdk;
    }
    for (const key of mirrorKeys) {
      if (ts[key] !== undefined) {
        typescriptConfig[key] = ts[key];
        javascriptConfig[key] = ts[key];
      }
    }
    for (const [key, value] of Object.entries(ts)) {
      if (key === 'tsdk') continue;
      if (typescriptConfig[key] === undefined) typescriptConfig[key] = value;
      if (javascriptConfig[key] === undefined) javascriptConfig[key] = value;
    }
    // Настройки сервера из manifest.defaultSettings и settings.languages.servers[id].settings
    const serverOverride = settings.languages?.servers?.[this.id]?.settings;
    const defaults = this.server.defaultSettings;
    const base: Record<string, unknown> = {
      typescript: typescriptConfig,
      javascript: javascriptConfig,
      vtsls: { autoUseWorkspaceTsdk: Boolean(tsdk) },
    };
    let merged = base;
    if (defaults && typeof defaults === 'object') {
      merged = deepMerge(merged, defaults as Record<string, unknown>);
    }
    if (serverOverride && typeof serverOverride === 'object') {
      merged = deepMerge(merged, serverOverride as Record<string, unknown>);
    }
    return merged;
  }

  async pushConfiguration(): Promise<void> {
    if (!this.connection || !this.initialized) return;
    const settings = await this.ctx.getSettings();
    const config = this.buildConfig(settings);
    try {
      this.connection.sendNotification('workspace/didChangeConfiguration', { settings: config });
    } catch (error) {
      this.ctx.log('warn', `Не удалось отправить didChangeConfiguration: ${String(error)}`);
    }
  }

  supports(method: string): boolean {
    if (!this.initialized) return this.mightSupport(method);
    const c = this.serverCapabilities as Record<string, any>;
    switch (method) {
      case 'textDocument/completion':
      case 'completionItem/resolve':
        return Boolean(c.completionProvider);
      case 'textDocument/hover':
        return Boolean(c.hoverProvider);
      case 'textDocument/signatureHelp':
        return Boolean(c.signatureHelpProvider);
      case 'textDocument/definition':
        return Boolean(c.definitionProvider);
      case 'textDocument/declaration':
        return Boolean(c.declarationProvider);
      case 'textDocument/typeDefinition':
        return Boolean(c.typeDefinitionProvider);
      case 'textDocument/implementation':
        return Boolean(c.implementationProvider);
      case 'textDocument/references':
        return Boolean(c.referencesProvider);
      case 'textDocument/documentHighlight':
        return Boolean(c.documentHighlightProvider);
      case 'textDocument/prepareRename':
      case 'textDocument/rename':
        return Boolean(c.renameProvider);
      case 'textDocument/codeAction':
      case 'codeAction/resolve':
        return Boolean(c.codeActionProvider);
      case 'textDocument/formatting':
        return Boolean(c.documentFormattingProvider);
      case 'textDocument/rangeFormatting':
        return Boolean(c.documentRangeFormattingProvider);
      case 'textDocument/onTypeFormatting':
        return Boolean(c.documentOnTypeFormattingProvider);
      case 'textDocument/semanticTokens/full':
      case 'textDocument/semanticTokens/range':
        return Boolean(c.semanticTokensProvider);
      case 'textDocument/inlayHint':
      case 'inlayHint/resolve':
        return Boolean(c.inlayHintProvider);
      case 'textDocument/foldingRange':
        return Boolean(c.foldingRangeProvider);
      case 'textDocument/documentSymbol':
        return Boolean(c.documentSymbolProvider);
      case 'workspace/symbol':
        return Boolean(c.workspaceSymbolProvider);
      case 'textDocument/documentLink':
      case 'documentLink/resolve':
        return Boolean(c.documentLinkProvider);
      case 'textDocument/codeLens':
      case 'codeLens/resolve':
        return Boolean(c.codeLensProvider);
      case 'textDocument/selectionRange':
        return Boolean(c.selectionRangeProvider);
      case 'textDocument/linkedEditingRange':
        return Boolean(c.linkedEditingRangeProvider);
      case 'textDocument/prepareCallHierarchy':
      case 'callHierarchy/incomingCalls':
      case 'callHierarchy/outgoingCalls':
        return Boolean(c.callHierarchyProvider);
      case 'textDocument/prepareTypeHierarchy':
      case 'typeHierarchy/supertypes':
      case 'typeHierarchy/subtypes':
        return Boolean(c.typeHierarchyProvider);
      case 'textDocument/documentColor':
        return Boolean(c.colorProvider);
      default:
        return false;
    }
  }

  private mightSupport(method: string): boolean {
    // До initialize ориентируемся на объявленные в манифесте возможности.
    const declared = this.server.capabilities ?? [];
    const map: Record<string, string> = {
      'textDocument/completion': 'completion',
      'completionItem/resolve': 'completion',
      'textDocument/hover': 'hover',
      'textDocument/signatureHelp': 'signatureHelp',
      'textDocument/definition': 'definition',
      'textDocument/declaration': 'definition',
      'textDocument/typeDefinition': 'definition',
      'textDocument/implementation': 'definition',
      'textDocument/references': 'references',
      'textDocument/documentHighlight': 'hover',
      'textDocument/prepareRename': 'rename',
      'textDocument/rename': 'rename',
      'textDocument/codeAction': 'codeActions',
      'codeAction/resolve': 'codeActions',
      'textDocument/formatting': 'formatting',
      'textDocument/rangeFormatting': 'formatting',
      'textDocument/onTypeFormatting': 'formatting',
      'textDocument/semanticTokens/full': 'semanticTokens',
      'textDocument/semanticTokens/range': 'semanticTokens',
      'textDocument/inlayHint': 'inlayHints',
      'inlayHint/resolve': 'inlayHints',
      'textDocument/foldingRange': 'folding',
      'textDocument/documentSymbol': 'symbols',
      'workspace/symbol': 'workspaceSymbols',
      'textDocument/documentLink': 'documentLinks',
      'documentLink/resolve': 'documentLinks',
      'textDocument/codeLens': 'codeLens',
      'codeLens/resolve': 'codeLens',
      'textDocument/selectionRange': 'selectionRange',
      'textDocument/linkedEditingRange': 'linkedEditing',
      'textDocument/prepareCallHierarchy': 'callHierarchy',
      'callHierarchy/incomingCalls': 'callHierarchy',
      'callHierarchy/outgoingCalls': 'callHierarchy',
      'textDocument/prepareTypeHierarchy': 'typeHierarchy',
      'typeHierarchy/supertypes': 'typeHierarchy',
      'typeHierarchy/subtypes': 'typeHierarchy',
    };
    const key = map[method];
    return key ? declared.includes(key) : false;
  }

  didOpen(document: TextDocument) {
    this.documentVersions.set(document.uri, document.version);
    if (!this.connection || !this.initialized) return;
    this.connection.sendNotification('textDocument/didOpen', {
      textDocument: {
        uri: document.uri,
        languageId: document.languageId,
        version: document.version,
        text: document.getText(),
      },
    });
  }

  didChange(event: {
    uri: string;
    version: number;
    changes: import('vscode-languageserver-protocol').TextDocumentContentChangeEvent[];
  }) {
    this.documentVersions.set(event.uri, event.version);
    if (!this.connection || !this.initialized) return;
    this.connection.sendNotification('textDocument/didChange', {
      textDocument: { uri: event.uri, version: event.version },
      contentChanges: event.changes,
    });
  }

  didClose(uri: string) {
    this.documentVersions.delete(uri);
    if (!this.connection || !this.initialized) return;
    this.connection.sendNotification('textDocument/didClose', {
      textDocument: { uri },
    });
  }

  didChangeWatchedFiles(changes: Array<{ uri: string; type: number }>) {
    if (!this.connection || !this.initialized || changes.length === 0) return;
    this.connection.sendNotification('workspace/didChangeWatchedFiles', { changes });
  }

  didChangeConfiguration(settings: ProjectSettings) {
    if (!this.connection || !this.initialized) return;
    const config = this.buildConfig(settings);
    this.connection.sendNotification('workspace/didChangeConfiguration', { settings: config });
  }

  async notify(method: string, params: any): Promise<void> {
    if (!this.connection || !this.initialized) return;
    this.connection.sendNotification(method, params);
  }

  async request(method: string, params: any, token?: CancellationToken): Promise<any> {
    await this.initialize();
    const connection = this.connection;
    if (!connection || !this.initialized) {
      return null;
    }
    const source = new CancellationTokenSource();
    let timer: NodeJS.Timeout | null = null;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        source.cancel();
        reject(new Error(`Таймаут запроса ${method}`));
      }, REQUEST_TIMEOUT_MS);
    });
    let linked: { dispose(): void } | null = null;
    if (token) {
      if (token.isCancellationRequested) {
        source.cancel();
      } else {
        linked = token.onCancellationRequested(() => source.cancel());
      }
    }
    const logLevel = this.ctx.settings().languages?.logLevel;
    const traceRequest = logLevel === 'debug' || logLevel === 'trace';
    if (traceRequest) {
      this.ctx.log('debug', `→ ${method}`, logLevel === 'trace' ? params : undefined);
    }
    try {
      const result = await Promise.race([
        connection.sendRequest<any>(method, params, source.token),
        timeout,
      ]);
      if (logLevel === 'trace') this.ctx.log('debug', `← ${method}`, result);
      return this.postProcess(method, result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/cancel/i.test(message) || source.token.isCancellationRequested) return null;
      if (/method not found/i.test(message)) return null;
      this.ctx.log('warn', `[${this.providerKey}] ${method}: ${message}`);
      return null;
    } finally {
      if (timer) clearTimeout(timer);
      linked?.dispose();
      source.dispose();
    }
  }

  private postProcess(method: string, result: any) {
    if (!result) return result;
    if (method === 'textDocument/semanticTokens/full' && this.legend) {
      return { ...result, data: remapSemanticTokens(result.data ?? [], this.legend) };
    }
    if (method === 'textDocument/semanticTokens/range' && this.legend) {
      return { ...result, data: remapSemanticTokens(result.data ?? [], this.legend) };
    }
    return result;
  }

  private cleanupProcess() {
    this.initialized = false;
    this.legend = null;
    this.serverCapabilities = {};
    this.capabilities = {};
    this.disposeConnection();
    this.process = null;
  }

  private disposeConnection() {
    if (this.connection) {
      try {
        this.connection.dispose();
      } catch {
        // соединение могло уже закрыться
      }
      this.connection = null;
    }
  }

  private scheduleRestart() {
    if (this.shuttingDown) return;
    if (this.restartAttempt >= RESTART_BACKOFF_MS.length) {
      this.setStatus('error', 'Сервер неоднократно падал — автоперезапуск остановлен');
      return;
    }
    const delay = RESTART_BACKOFF_MS[this.restartAttempt];
    this.restartAttempt += 1;
    this.setStatus('starting', `Перезапуск через ${Math.round(delay / 1000)} с…`);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.shuttingDown) return;
      void this.initialize().catch((error) => {
        this.ctx.log('error', `Не удалось перезапустить ${this.providerKey}: ${String(error)}`);
      });
    }, delay);
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const connection = this.connection;
    const child = this.process;
    if (connection && this.initialized) {
      try {
        await Promise.race([
          connection.sendRequest('shutdown', null),
          new Promise((resolve) => setTimeout(resolve, 1000)),
        ]);
        connection.sendNotification('exit', null);
      } catch {
        // игнорируем ошибки завершения
      }
    }
    this.cleanupProcess();
    if (child && child.exitCode === null) {
      try {
        child.kill();
      } catch {
        // процесс мог уже завершиться
      }
    }
    this.setStatus('stopped');
  }
}
