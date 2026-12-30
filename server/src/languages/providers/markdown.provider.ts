import { promises as fs } from 'fs';
import { URI } from 'vscode-uri';
import { TextDocument } from 'vscode-languageserver-textdocument';
import type { CancellationToken, Diagnostic, ServerCapabilities } from 'vscode-languageserver-protocol';
import type { ProjectSettings } from '@dev-brain/language-core';
import type { ProviderStatusValue } from './provider-status.service';
import type { LanguageProvider, ProviderContext } from './provider.types';
import {
  buildTaskSpecCompletionItems,
  collectTaskSpecPaths,
  getTaskSpecCompletionContext,
  isTaskFilePath,
} from './task-spec-completion';

const esmImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<any>;

const NO_CANCEL: CancellationToken = {
  isCancellationRequested: false,
  onCancellationRequested: () => ({ dispose: () => undefined }),
};

function createEmitter<T>() {
  const listeners = new Set<(event: T) => void>();
  return {
    event(listener: (event: T) => void) {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    fire(event: T) {
      for (const listener of Array.from(listeners)) {
        try {
          listener(event);
        } catch {
          // ошибки слушателей не должны ломать сервис
        }
      }
    },
  };
}

function mapMarkdownToken(token: any): any {
  return {
    type: token.type,
    markup: token.markup ?? '',
    content: token.content ?? '',
    map: token.map ?? null,
    children: Array.isArray(token.children) ? token.children.map(mapMarkdownToken) : null,
  };
}

/**
 * Встроенный провайдер Markdown на vscode-markdown-languageservice:
 * outline, folding, selectionRange, document links, completion путей,
 * диагностика битых ссылок, hover, references, definition, rename, code actions.
 */
export class MarkdownLanguageProvider implements LanguageProvider {
  readonly kind = 'builtin' as const;
  readonly id: string;
  readonly packId: string;
  readonly providerKey: string;
  readonly languageIds: string[];
  status: ProviderStatusValue = 'stopped';
  statusMessage?: string;
  capabilities: ServerCapabilities = {
    completionProvider: { triggerCharacters: ['/', '\\', '#', '(', '['] },
    hoverProvider: true,
    documentSymbolProvider: true,
    workspaceSymbolProvider: true,
    foldingRangeProvider: true,
    selectionRangeProvider: true,
    documentLinkProvider: { resolveProvider: true },
    referencesProvider: true,
    definitionProvider: true,
    documentHighlightProvider: true,
    renameProvider: { prepareProvider: true },
    codeActionProvider: { codeActionKinds: ['quickfix', 'refactor', 'source'] },
    documentFormattingProvider: true,
  };

  private mod: any = null;
  private service: any = null;
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private disposed = false;
  private validationTimers = new Map<string, NodeJS.Timeout>();
  private scannedDocuments = new Map<string, TextDocument>();
  private readonly workspace: any;
  private readonly docCreated = createEmitter<any>();
  private readonly docChanged = createEmitter<any>();
  private readonly docDeleted = createEmitter<any>();

  constructor(
    private readonly ctx: ProviderContext,
    packId: string,
    serverId: string,
    languageIds: string[],
  ) {
    this.id = serverId;
    this.packId = packId;
    this.providerKey = `${packId}:${serverId}`;
    this.languageIds = languageIds;
    this.workspace = this.buildWorkspace();
  }

  private buildWorkspace() {
    const ctx = this.ctx;
    const rootUri = URI.parse(ctx.rootUri);
    const self = this;
    return {
      get workspaceFolders() {
        return [rootUri];
      },
      onDidChangeMarkdownDocument: self.docChanged.event,
      onDidCreateMarkdownDocument: self.docCreated.event,
      onDidDeleteMarkdownDocument: self.docDeleted.event,
      async getAllMarkdownDocuments() {
        const result = new Map<string, TextDocument>();
        for (const document of ctx.documents.list()) {
          if (self.languageIds.includes(document.languageId)) {
            result.set(document.uri, document);
          }
        }
        if (ctx.listProjectFiles) {
          const files = await ctx.listProjectFiles([
            '.md',
            '.markdown',
            '.mdx',
            '.mkd',
            '.mdwn',
            '.mdown',
            '.mkdn',
          ]);
          for (const file of files.slice(0, 500)) {
            const uri = URI.file(file).toString();
            if (result.has(uri)) continue;
            try {
              const stat = await fs.stat(file);
              if (stat.size > 1024 * 1024) continue;
              const text = await fs.readFile(file, 'utf8');
              result.set(uri, TextDocument.create(uri, 'markdown', 0, text));
            } catch {
              // файл мог исчезнуть
            }
          }
        }
        return result.values();
      },
      hasMarkdownDocument(resource: URI) {
        const uri = resource.toString();
        if (ctx.documents.get(uri)) return true;
        return /\.(md|markdown|mdx|mkd|mdwn|mdown|mkdn)$/i.test(resource.fsPath);
      },
      async openMarkdownDocument(resource: URI) {
        const uri = resource.toString();
        const open = ctx.documents.get(uri);
        if (open) return open;
        if (!self.isMarkdownUri(uri)) return undefined;
        const cached = self.scannedDocuments.get(uri);
        if (cached && cached.version > 0) return cached;
        if (cached && self.scannedDocuments.has(`${uri}:disk`)) return cached;
        try {
          const text = await fs.readFile(resource.fsPath, 'utf8');
          const document = TextDocument.create(uri, 'markdown', 0, text);
          self.scannedDocuments.set(`${uri}:disk`, document);
          return document;
        } catch {
          return undefined;
        }
      },
      async stat(resource: URI) {
        try {
          const stat = await fs.stat(resource.fsPath);
          return { isDirectory: stat.isDirectory() };
        } catch {
          return undefined;
        }
      },
      async readDirectory(resource: URI) {
        try {
          const entries = await fs.readdir(resource.fsPath, { withFileTypes: true });
          return entries.map((entry) => [entry.name, { isDirectory: entry.isDirectory() }] as const);
        } catch {
          return [];
        }
      },
    };
  }

  private isMarkdownUri(uri: string) {
    try {
      const parsed = URI.parse(uri);
      return /\.(md|markdown|mdx|mkd|mdwn|mdown|mkdn)$/i.test(parsed.fsPath);
    } catch {
      return /\.(md|markdown|mdx)$/i.test(uri);
    }
  }

  isInitialized() {
    return this.initialized;
  }

  private setStatus(status: ProviderStatusValue, message?: string) {
    this.status = status;
    this.statusMessage = message;
    this.ctx.setStatus(this.packId, this.id, status, message, this.languageIds);
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.doInitialize().finally(() => {
      this.initPromise = null;
    });
    return this.initPromise;
  }

  private async doInitialize(): Promise<void> {
    this.disposed = false;
    this.setStatus('starting');
    try {
      this.mod = await esmImport('vscode-markdown-languageservice');
      const mdItModule = await esmImport('markdown-it');
      const MarkdownIt = mdItModule.default ?? mdItModule;
      const md = new MarkdownIt({ html: true, linkify: true, typographer: false });
      const mod = this.mod;
      const parser = {
        slugifier: mod.githubSlugifier,
        tokenize: async (document: TextDocument) => {
          try {
            return md.parse(document.getText(), {}).map(mapMarkdownToken);
          } catch {
            return [];
          }
        },
      };
      const logger = {
        get level() {
          return mod.LogLevel?.Off ?? 0;
        },
        log: () => undefined,
      };
      this.service = mod.createLanguageService({
        workspace: this.workspace,
        parser,
        logger,
        markdownFileExtensions: ['md', 'markdown', 'mdown', 'mkdn', 'mkd', 'mdwn', 'mdtxt', 'mdtext'],
        knownLinkedToFileExtensions: [
          'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'pdf', 'json', 'jsonc', 'ts', 'tsx', 'js',
          'jsx', 'mjs', 'cjs', 'txt', 'yml', 'yaml', 'html', 'htm', 'css', 'scss', 'less', 'md',
        ],
        excludePaths: ['**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**'],
      });
      this.initialized = true;
      this.setStatus('ready');
    } catch (error) {
      this.setStatus('error', `Не удалось запустить Markdown Language Service: ${String(error)}`);
      this.ctx.log('error', `Markdown provider: ${String(error)}`);
    }
  }

  private scheduleValidation(uri: string) {
    const existing = this.validationTimers.get(uri);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.validationTimers.delete(uri);
      void this.validate(uri).catch((error) => {
        this.ctx.log('warn', `Markdown diagnostics ${uri}: ${String(error)}`);
      });
    }, 100);
    this.validationTimers.set(uri, timer);
  }

  private diagnosticOptions(settings: ProjectSettings) {
    const mod = this.mod;
    const validate = settings.markdown?.validateLinks !== false;
    const level = validate
      ? mod.DiagnosticLevel?.warning ?? 'warning'
      : mod.DiagnosticLevel?.ignore ?? 'ignore';
    return {
      validateReferences: level,
      validateFragmentLinks: level,
      validateFileLinks: level,
      validateMarkdownFileLinkFragments: level,
      validateUnusedLinkDefinitions: mod.DiagnosticLevel?.ignore ?? 'ignore',
      validateDuplicateLinkDefinitions: level,
      ignoreLinks: [
        '**/node_modules/**',
        '**/.git/**',
        '**/dist/**',
        '**/build/**',
      ],
    };
  }

  private async validate(uri: string) {
    if (!this.service || this.disposed) return;
    const document = this.ctx.documents.get(uri);
    if (!document) return;
    const settings = await this.ctx.getSettings();
    try {
      const diagnostics: Diagnostic[] = await this.service.computeDiagnostics(
        document,
        this.diagnosticOptions(settings),
        NO_CANCEL,
      );
      if (this.ctx.documents.get(uri)?.version !== document.version) return;
      this.ctx.publishDiagnostics(uri, diagnostics ?? [], document.version);
    } catch (error) {
      this.ctx.log('debug', `Markdown diagnostics failed: ${String(error)}`);
    }
  }

  private revalidateAllOpen() {
    for (const document of this.ctx.documents.list()) {
      if (this.languageIds.includes(document.languageId)) {
        this.scheduleValidation(document.uri);
      }
    }
  }

  didOpen(document: TextDocument) {
    this.docCreated.fire(document);
    this.scheduleValidation(document.uri);
    // Сброс кэша дисковых документов, чтобы ссылки видели актуальный диск
    this.scannedDocuments.clear();
  }

  didChange(event: { uri: string; version: number; changes: any[] }) {
    const document = this.ctx.documents.get(event.uri);
    if (document) this.docChanged.fire(document);
    this.scheduleValidation(event.uri);
  }

  didClose(uri: string) {
    this.docDeleted.fire(URI.parse(uri));
    const timer = this.validationTimers.get(uri);
    if (timer) clearTimeout(timer);
    this.validationTimers.delete(uri);
    this.scannedDocuments.clear();
    this.ctx.publishDiagnostics(uri, []);
  }

  didChangeWatchedFiles() {
    this.scannedDocuments.clear();
    this.revalidateAllOpen();
  }

  didChangeConfiguration() {
    this.revalidateAllOpen();
  }

  supports(method: string): boolean {
    switch (method) {
      case 'textDocument/completion':
      case 'textDocument/hover':
      case 'textDocument/documentSymbol':
      case 'workspace/symbol':
      case 'textDocument/foldingRange':
      case 'textDocument/selectionRange':
      case 'textDocument/documentLink':
      case 'documentLink/resolve':
      case 'textDocument/references':
      case 'textDocument/definition':
      case 'textDocument/documentHighlight':
      case 'textDocument/prepareRename':
      case 'textDocument/rename':
      case 'textDocument/codeAction':
      case 'codeAction/resolve':
      case 'textDocument/formatting':
        return true;
      default:
        return false;
    }
  }

  async notify(): Promise<void> {
    // push-диагностика
  }

  private async getTaskSpecCompletion(params: any): Promise<any | null> {
    const uri = params?.textDocument?.uri;
    const position = params?.position;
    if (typeof uri !== 'string' || !position) return null;
    let fsPath: string;
    try {
      fsPath = URI.parse(uri).fsPath;
    } catch {
      return null;
    }
    if (!isTaskFilePath(this.ctx.projectPath, fsPath)) return null;
    const document = this.ctx.documents.get(uri);
    if (!document) return null;
    const context = getTaskSpecCompletionContext(document.getText(), position);
    if (!context) return null;
    const entries = await collectTaskSpecPaths(this.ctx.projectPath);
    return { isIncomplete: false, items: buildTaskSpecCompletionItems(entries, context) };
  }

  async request(method: string, params: any): Promise<any> {
    if (method === 'textDocument/completion') {
      const taskSpecCompletion = await this.getTaskSpecCompletion(params);
      if (taskSpecCompletion) return taskSpecCompletion;
    }
    if (!this.service) return null;
    if (method === 'workspace/symbol') {
      return (await this.service.getWorkspaceSymbols(String(params?.query ?? ''), NO_CANCEL)) ?? [];
    }
    const uri = params?.textDocument?.uri;
    const document = uri ? this.ctx.documents.get(uri) : undefined;
    if (!document) return null;
    switch (method) {
      case 'textDocument/completion': {
        const settings = await this.ctx.getSettings();
        const items =
          (await this.service.getCompletionItems(
            document,
            params.position,
            {
              includeWorkspaceHeaderCompletions:
                settings.markdown?.suggestPaths === false
                  ? this.mod.IncludeWorkspaceHeaderCompletions?.never ?? 'never'
                  : this.mod.IncludeWorkspaceHeaderCompletions?.onDoubleHash ?? 'onDoubleHash',
            },
            NO_CANCEL,
          )) ?? [];
        return { isIncomplete: false, items };
      }
      case 'textDocument/hover':
        return (await this.service.getHover(document, params.position, NO_CANCEL)) ?? null;
      case 'textDocument/documentSymbol':
        return (
          (await this.service.getDocumentSymbols(
            document,
            { includeLinkDefinitions: true },
            NO_CANCEL,
          )) ?? []
        );
      case 'textDocument/foldingRange':
        return (await this.service.getFoldingRanges(document, NO_CANCEL)) ?? [];
      case 'textDocument/selectionRange':
        return (
          (await this.service.getSelectionRanges(
            document,
            Array.isArray(params.positions) ? params.positions : [params.position],
            NO_CANCEL,
          )) ?? []
        );
      case 'textDocument/documentLink':
        return (await this.service.getDocumentLinks(document, NO_CANCEL)) ?? [];
      case 'documentLink/resolve':
        return (await this.service.resolveDocumentLink(params, NO_CANCEL)) ?? params;
      case 'textDocument/references':
        return (
          (await this.service.getReferences(
            document,
            params.position,
            { includeDeclaration: params.context?.includeDeclaration !== false },
            NO_CANCEL,
          )) ?? []
        );
      case 'textDocument/definition':
        return (await this.service.getDefinition(document, params.position, NO_CANCEL)) ?? null;
      case 'textDocument/documentHighlight':
        return (
          (await this.service.getDocumentHighlights(document, params.position, NO_CANCEL)) ?? []
        );
      case 'textDocument/prepareRename': {
        const result = await this.service.prepareRename(document, params.position, NO_CANCEL);
        return result ?? null;
      }
      case 'textDocument/rename': {
        if (!params.newName) return null;
        return (
          (await this.service.getRenameEdit(document, params.position, params.newName, NO_CANCEL)) ??
          null
        );
      }
      case 'textDocument/codeAction':
        return (
          (await this.service.getCodeActions(
            document,
            params.range,
            params.context ?? { diagnostics: [] },
            NO_CANCEL,
          )) ?? []
        );
      case 'codeAction/resolve':
        return params;
      case 'textDocument/formatting':
        return (
          (await this.service.organizeLinkDefinitions(
            document,
            { removeUnused: false },
            NO_CANCEL,
          )) ?? []
        );
      default:
        return null;
    }
  }

  async shutdown(): Promise<void> {
    this.disposed = true;
    for (const timer of this.validationTimers.values()) clearTimeout(timer);
    this.validationTimers.clear();
    try {
      this.service?.dispose?.();
    } catch {
      // игнорируем
    }
    this.service = null;
    this.initialized = false;
    this.setStatus('stopped');
  }
}
