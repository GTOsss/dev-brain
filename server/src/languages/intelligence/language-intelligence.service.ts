import { Injectable, Logger } from '@nestjs/common';
import { promises as fs } from 'fs';
import * as path from 'path';
import { CancellationToken } from 'vscode-jsonrpc/node';
import type { Diagnostic } from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';
import { detectLanguage } from '@dev-brain/language-core';
import type { LanguageRegistrySnapshot, ProjectSettings } from '@dev-brain/language-core';
import { DocumentStore } from '../documents/document-store';
import { ProviderRegistry } from '../providers/provider-registry';
import type { ProviderContext } from '../providers/provider.types';
import { ProviderStatusService } from '../providers/provider-status.service';
import { LanguagePackLoader, type LoadedLanguagePack } from '../registry/language-pack.loader';
import { ProjectSettingsService } from '../registry/project-settings.service';
import { LanguageRegistryService } from '../registry/language-registry.service';
import { WorkspaceFilesService } from '../workspace/workspace-files.service';
import { LanguageSessionRegistry } from '../gateway/language-session-registry.service';

export interface IntelligenceDiagnostic {
  uri: string;
  diagnostics: Diagnostic[];
  version?: number;
}

/**
 * Эфемерная серверная сессия для AI-инструментов, когда в проекте нет
 * подключённого браузерного LSP-клиента. Поднимает провайдеры по требованию;
 * документы читает с диска.
 */
export class EphemeralIntelligenceSession {
  private readonly documents = new DocumentStore();
  private readonly diagnosticsMap = new Map<string, Diagnostic[]>();
  private readonly providerRegistry: ProviderRegistry;
  readonly ctx: ProviderContext;
  private closed = false;

  constructor(
    private readonly projectPath: string,
    private readonly snapshot: LanguageRegistrySnapshot,
    private readonly settings: ProjectSettings,
    loader: LanguagePackLoader,
    workspaceFiles: WorkspaceFilesService,
    statuses: ProviderStatusService,
    private readonly logger: Logger,
    packs: LoadedLanguagePack[],
  ) {
    this.ctx = {
      projectId: '',
      projectPath,
      rootUri: URI.file(projectPath).toString(),
      documents: this.documents,
      settings: () => settings,
      getSettings: async () => settings,
      resolvePackFile: (packId, assetPath) => loader.resolvePackFile(packId, assetPath),
      dataDir: loader.getDataDir(),
      listProjectFiles: (extensions) => workspaceFiles.listFiles(projectPath, extensions),
      publishDiagnostics: (uri, diagnostics) => {
        if (!diagnostics || diagnostics.length === 0) {
          this.diagnosticsMap.delete(uri);
        } else {
          this.diagnosticsMap.set(uri, diagnostics);
        }
      },
      setStatus: (packId, providerId, status, message, languageIds) => {
        statuses.set({
          projectId: '',
          packId,
          providerId,
          status,
          message,
          languageIds: languageIds ?? [],
        });
      },
      applyWorkspaceEdit: async () => ({
        applied: false,
        failureReason: 'Нет подключённого редактора для применения правок',
      }),
      notifyClient: () => undefined,
      log: (level, message) => {
        if (level === 'error') this.logger.error(message);
        else if (level === 'warn') this.logger.warn(message);
        else this.logger.debug(message);
      },
    };
    this.providerRegistry = new ProviderRegistry(this.ctx, snapshot, packs);
    void this.projectPath;
  }

  private async ensureDocument(
    uri: string,
  ): Promise<import('vscode-languageserver-textdocument').TextDocument | null> {
    const existing = this.documents.get(uri);
    if (existing) return existing;
    let filePath: string;
    try {
      filePath = URI.parse(uri).fsPath;
    } catch {
      return null;
    }
    let text: string;
    try {
      const stat = await fs.stat(filePath);
      if (stat.size > 2 * 1024 * 1024) return null;
      text = await fs.readFile(filePath, 'utf8');
    } catch {
      return null;
    }
    const detected = detectLanguage(this.snapshot, {
      path: filePath,
      firstLine: text.split(/\r?\n/, 1)[0],
      settings: this.settings,
    });
    const languageId = detected.languageId ?? 'plaintext';
    const doc = this.documents.open(uri, languageId, 1, text);
    this.providerRegistry.activateLanguage(languageId);
    for (const provider of this.providerRegistry.getChain(languageId)) {
      void provider.initialize().then(() => {
        if (provider.isInitialized()) provider.didOpen?.(doc);
      });
    }
    return doc;
  }

  async request(method: string, params: any): Promise<any> {
    const uri = params?.textDocument?.uri;
    if (uri) await this.ensureDocument(uri);
    const languageId = uri ? this.documents.getLanguageId(uri) : null;
    if (languageId) {
      for (const provider of this.providerRegistry.getChain(languageId)) {
        if (!provider.supports(method)) continue;
        try {
          if (!provider.isInitialized()) await provider.initialize();
          if (!provider.isInitialized() || !provider.supports(method)) continue;
          const result = await provider.request(method, params, CancellationToken.None);
          if (result !== null && result !== undefined) return result;
        } catch (error) {
          this.logger.debug(`intelligence ${method} ${provider.providerKey}: ${String(error)}`);
        }
      }
      return null;
    }
    if (method === 'workspace/symbol') {
      const merged: any[] = [];
      const seen = new Set<string>();
      for (const provider of this.providerRegistry.getProviders()) {
        if (!provider.supports('workspace/symbol')) continue;
        try {
          if (!provider.isInitialized()) await provider.initialize();
          if (!provider.isInitialized()) continue;
          const result = await provider.request(method, params, CancellationToken.None);
          for (const symbol of Array.isArray(result) ? result : []) {
            const key = `${symbol?.name}|${symbol?.location?.uri}|${JSON.stringify(symbol?.location?.range ?? null)}`;
            if (seen.has(key)) continue;
            seen.add(key);
            merged.push(symbol);
          }
        } catch {
          // пропускаем провайдер
        }
      }
      return merged;
    }
    return null;
  }

  getDiagnostics(uri?: string): IntelligenceDiagnostic[] {
    if (uri) {
      const list = this.diagnosticsMap.get(uri);
      return list ? [{ uri, diagnostics: list }] : [];
    }
    return Array.from(this.diagnosticsMap.entries()).map(([itemUri, diagnostics]) => ({
      uri: itemUri,
      diagnostics,
    }));
  }

  async waitForDiagnostics(uri: string, timeoutMs = 1000): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (this.diagnosticsMap.has(uri)) return;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  }

  async shutdown() {
    if (this.closed) return;
    this.closed = true;
    await this.providerRegistry.shutdown();
    this.documents.clear();
    this.diagnosticsMap.clear();
  }
}

/**
 * Сервис языковой интеллектуальности для AI-агентов и панелей:
 * getDiagnostics, getOutline, findSymbols, getHover, findReferences, getDefinition.
 * Если в проекте есть активная LSP-сессия — использует её (видит несохранённые
 * буферы); иначе поднимает эфемерную сессию по файлам на диске.
 */
@Injectable()
export class LanguageIntelligenceService {
  private readonly logger = new Logger(LanguageIntelligenceService.name);

  constructor(
    private readonly registry: LanguageRegistryService,
    private readonly loader: LanguagePackLoader,
    private readonly settings: ProjectSettingsService,
    private readonly workspaceFiles: WorkspaceFilesService,
    private readonly statuses: ProviderStatusService,
    private readonly sessions: LanguageSessionRegistry,
  ) {}

  private async withEphemeral<T>(
    projectId: string,
    projectPath: string,
    callback: (session: EphemeralIntelligenceSession) => Promise<T>,
  ): Promise<T> {
    const effectiveSettings = await this.settings.getEffective(projectPath);
    const snapshot = await this.registry.getSnapshotWithSettings(effectiveSettings, projectId);
    const packs = await this.loader.getPacks();
    const session = new EphemeralIntelligenceSession(
      projectPath,
      snapshot,
      effectiveSettings,
      this.loader,
      this.workspaceFiles,
      this.statuses,
      this.logger,
      packs,
    );
    try {
      return await callback(session);
    } finally {
      await session.shutdown().catch(() => undefined);
    }
  }

  async getDiagnostics(
    projectId: string,
    projectPath: string,
    uri?: string,
  ): Promise<IntelligenceDiagnostic[]> {
    if (uri) {
      const active = this.sessions.getSessionWithDocument(projectId, uri);
      if (active) return active.getDiagnosticsSnapshot(uri);
    } else {
      const active = this.sessions.getSession(projectId);
      if (active) {
        const snapshot = active.getDiagnosticsSnapshot();
        if (snapshot.length > 0) return snapshot;
      }
    }
    return this.withEphemeral(projectId, projectPath, async (session) => {
      if (uri) {
        await session.request('textDocument/documentSymbol', { textDocument: { uri } });
        await session.waitForDiagnostics(uri, 900);
      }
      return session.getDiagnostics(uri);
    });
  }

  async getOutline(projectId: string, projectPath: string, uri: string) {
    const active = this.sessions.getSessionWithDocument(projectId, uri);
    if (active) {
      const symbols = await active.requestAsIntelligence('textDocument/documentSymbol', {
        textDocument: { uri },
      });
      return { uri, symbols: symbols ?? [] };
    }
    return this.withEphemeral(projectId, projectPath, async (session) => {
      const result = await session.request('textDocument/documentSymbol', { textDocument: { uri } });
      return { uri, symbols: result ?? [] };
    });
  }

  async findSymbols(projectId: string, projectPath: string, query: string) {
    const active = this.sessions.getSession(projectId);
    if (active) {
      const result = await active.requestAsIntelligence('workspace/symbol', { query: query ?? '' });
      return { query, symbols: Array.isArray(result) ? result : [] };
    }
    return this.withEphemeral(projectId, projectPath, async (session) => {
      const result = await session.request('workspace/symbol', { query: query ?? '' });
      return { query, symbols: Array.isArray(result) ? result : [] };
    });
  }

  async getHover(
    projectId: string,
    projectPath: string,
    uri: string,
    position: { line: number; character: number },
  ) {
    const active = this.sessions.getSessionWithDocument(projectId, uri);
    if (active) {
      const hover = await active.requestAsIntelligence('textDocument/hover', {
        textDocument: { uri },
        position,
      });
      return { uri, position, hover: hover ?? null };
    }
    return this.withEphemeral(projectId, projectPath, async (session) => {
      const result = await session.request('textDocument/hover', {
        textDocument: { uri },
        position,
      });
      return { uri, position, hover: result ?? null };
    });
  }

  async findReferences(
    projectId: string,
    projectPath: string,
    uri: string,
    position: { line: number; character: number },
    includeDeclaration = true,
  ) {
    const active = this.sessions.getSessionWithDocument(projectId, uri);
    if (active) {
      const result = await active.requestAsIntelligence('textDocument/references', {
        textDocument: { uri },
        position,
        context: { includeDeclaration },
      });
      return { uri, position, references: Array.isArray(result) ? result : [] };
    }
    return this.withEphemeral(projectId, projectPath, async (session) => {
      const result = await session.request('textDocument/references', {
        textDocument: { uri },
        position,
        context: { includeDeclaration },
      });
      return { uri, position, references: Array.isArray(result) ? result : [] };
    });
  }

  async getDefinition(
    projectId: string,
    projectPath: string,
    uri: string,
    position: { line: number; character: number },
  ) {
    const active = this.sessions.getSessionWithDocument(projectId, uri);
    if (active) {
      const result = await active.requestAsIntelligence('textDocument/definition', {
        textDocument: { uri },
        position,
      });
      return { uri, position, definitions: result ?? null };
    }
    return this.withEphemeral(projectId, projectPath, async (session) => {
      const result = await session.request('textDocument/definition', {
        textDocument: { uri },
        position,
      });
      return { uri, position, definitions: result ?? null };
    });
  }

  async getFileText(projectPath: string, relativePath: string): Promise<string | null> {
    try {
      const resolved = path.resolve(projectPath, relativePath);
      const root = path.resolve(projectPath);
      const relative = path.relative(root, resolved);
      if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
      return await fs.readFile(resolved, 'utf8');
    } catch {
      return null;
    }
  }
}
