import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter } from 'events';
import {
  capabilitiesFromFlags,
  detectLanguage,
  registerLanguageAlias,
} from '@dev-brain/language-core';
import type {
  LanguageCapabilities,
  LanguageDto,
  LanguagePackDto,
  LanguageRegistrySnapshot,
  LanguageServerStatus,
  ProjectSettings,
} from '@dev-brain/language-core';
import { LanguagePackLoader, type LoadedLanguagePack } from './language-pack.loader';
import { ProjectSettingsService } from './project-settings.service';
import { ProviderStatusService } from '../providers/provider-status.service';

@Injectable()
export class LanguageRegistryService {
  private readonly logger = new Logger(LanguageRegistryService.name);
  private readonly events = new EventEmitter();
  private version = 1;

  onDidChange(listener: (snapshot: { version: number }) => void): () => void {
    this.events.on('changed', listener);
    return () => this.events.off('changed', listener);
  }

  private emitChanged() {
    this.events.emit('changed', { version: this.version });
  }

  constructor(
    private readonly loader: LanguagePackLoader,
    private readonly projectSettings: ProjectSettingsService,
    private readonly providerStatuses: ProviderStatusService,
  ) {}

  getVersion() {
    return this.version;
  }

  bumpVersion() {
    this.version += 1;
    this.emitChanged();
    return this.version;
  }

  async reload(): Promise<LanguageRegistrySnapshot> {
    await this.loader.reload();
    this.bumpVersion();
    this.logger.log('Реестр языковых паков перезагружен');
    return this.getSnapshot();
  }

  private isPackEnabled(pack: LoadedLanguagePack, settings: ProjectSettings): boolean {
    if (!pack.enabled) return false;
    const langSettings = settings.languages ?? {};
    const disabledPacks = Array.isArray(langSettings.disabledPacks)
      ? langSettings.disabledPacks
      : [];
    if (disabledPacks.includes(pack.id)) return false;
    const enabledPacks = Array.isArray(langSettings.enabledPacks)
      ? langSettings.enabledPacks
      : [];
    if (enabledPacks.length > 0 && !enabledPacks.includes(pack.id)) return false;
    const packFlags = (langSettings as Record<string, unknown>).packs;
    if (packFlags && typeof packFlags === 'object' && (packFlags as Record<string, unknown>)[pack.id] === false) {
      return false;
    }
    return true;
  }

  private serverEnabled(serverId: string, settings: ProjectSettings, defaultEnabled = true) {
    const override = settings.languages?.servers?.[serverId];
    if (override && override.enabled === false) return false;
    return defaultEnabled;
  }

  private capabilitiesForLanguage(
    pack: LoadedLanguagePack,
    languageId: string,
    enabled: boolean,
    settings: ProjectSettings,
    projectId: string | null,
  ): { capabilities: LanguageCapabilities; servers: LanguageServerStatus[] } {
    const capabilities: Record<string, boolean> = {};
    const servers: LanguageServerStatus[] = [];
    if (!enabled) return { capabilities: capabilitiesFromFlags({}), servers };

    const language = pack.manifest.languages.find((item) => item.id === languageId);
    if (language?.grammar) capabilities.highlight = true;
    if (language?.treeSitter) {
      capabilities.folding = true;
      capabilities.symbols = true;
      capabilities.selectionRange = true;
    }
    if (language?.configuration) {
      capabilities.highlight = capabilities.highlight || false;
    }

    for (const server of pack.manifest.servers ?? []) {
      const ids = server.languages ?? server.languageIds ?? [];
      if (!ids.includes(languageId)) continue;
      if (!this.serverEnabled(server.id, settings, server.enabled !== false)) continue;
      const statusEntry = projectId
        ? this.providerStatuses.get(projectId, pack.id, server.id)
        : undefined;
      const status = statusEntry?.status ?? (server.provider ? 'ready' : server.bundled ? 'starting' : 'starting');
      servers.push({
        id: server.id,
        packId: pack.id,
        name: server.name ?? server.id,
        status,
        message: statusEntry?.message,
        languageIds: ids,
      });
      const available = status !== 'missing' && status !== 'error';
      if (!available) continue;
      for (const capability of server.capabilities ?? []) {
        capabilities[capability] = true;
      }
    }

    return { capabilities: capabilitiesFromFlags(capabilities), servers };
  }

  async getSnapshot(projectPath?: string | null, projectId?: string | null): Promise<LanguageRegistrySnapshot> {
    const settings: ProjectSettings = projectPath
      ? await this.projectSettings.getEffective(projectPath)
      : {};
    return this.getSnapshotWithSettings(settings, projectId ?? null);
  }

  async getSnapshotWithSettings(
    settings: ProjectSettings,
    projectId: string | null,
  ): Promise<LanguageRegistrySnapshot> {
    const packs = await this.loader.getPacks();
    const packDtos: LanguagePackDto[] = [];
    const languages: LanguageDto[] = [];
    const grammars: LanguageRegistrySnapshot['grammars'] = [];
    const snippets: LanguageRegistrySnapshot['snippets'] = [];

    for (const pack of packs) {
      const enabled = this.isPackEnabled(pack, settings);
      const manifest = pack.manifest;
      packDtos.push({
        id: pack.id,
        name: pack.name,
        version: pack.version,
        description: pack.description,
        builtin: pack.builtin,
        enabled,
        engine: pack.engine,
        languageIds: manifest.languages.map((lang) => lang.id),
        path: pack.builtin ? undefined : pack.rootDir,
      });
      if (!enabled) continue;

      for (const grammar of manifest.grammars ?? []) {
        grammars.push({ ...grammar, packId: pack.id });
      }
      for (const snippet of manifest.snippets ?? []) {
        snippets.push({ ...snippet, packId: pack.id });
      }

      for (const language of manifest.languages) {
        registerLanguageAlias(language.id, language.id);
        for (const alias of language.aliases ?? []) {
          registerLanguageAlias(alias, language.id);
        }
        const { capabilities, servers } = this.capabilitiesForLanguage(
          pack,
          language.id,
          true,
          settings,
          projectId,
        );
        const languageGrammars = (manifest.grammars ?? []).filter(
          (grammar) =>
            grammar.language === language.id ||
            (grammar.injectTo && language.grammar && grammar.injectTo.length > 0),
        );
        const primaryGrammar = (manifest.grammars ?? []).find(
          (grammar) => grammar.language === language.id,
        );
        const languageSnippets = (manifest.snippets ?? []).filter(
          (snippet) => snippet.language === language.id,
        );
        languages.push({
          id: language.id,
          name: language.aliases?.[0] ?? language.id,
          aliases: language.aliases ?? [language.id],
          extensions: language.extensions ?? [],
          filenames: language.filenames ?? [],
          filenamePatterns: language.filenamePatterns ?? [],
          firstLine: language.firstLine,
          mimetypes: language.mimetypes ?? [],
          packId: pack.id,
          enabled: true,
          capabilities,
          grammarScopeName: primaryGrammar?.scopeName,
          grammars: languageGrammars,
          configurationPath: language.configuration,
          snippets: languageSnippets,
          treeSitter: language.treeSitter,
          servers,
          comments: language.comments,
          embeddedLanguages: language.embeddedLanguages,
          color: language.color,
        });
      }
    }

    const version = this.version;
    return {
      version,
      etag: `"lang-${version}-${packs.length}-${languages.length}"`,
      packs: packDtos,
      languages,
      grammars,
      snippets,
      settings,
    };
  }

  async detectForPath(
    projectPath: string,
    projectId: string | null,
    filePath: string,
    firstLine?: string,
  ) {
    const snapshot = await this.getSnapshot(projectPath, projectId);
    return {
      ...detectLanguage(snapshot, { path: filePath, firstLine, settings: snapshot.settings }),
      snapshot,
    };
  }
}
