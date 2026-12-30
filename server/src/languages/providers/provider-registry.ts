import type { LanguageRegistrySnapshot, ServerManifest } from '@dev-brain/language-core';
import type { LoadedLanguagePack } from '../registry/language-pack.loader';
import { ExternalLspProvider } from './external-lsp.provider';
import { JsonLanguageProvider } from './json.provider';
import { MarkdownLanguageProvider } from './markdown.provider';
import { BaselineLanguageProvider } from './baseline.provider';
import type { LanguageProvider, ProviderContext } from './provider.types';

function serverLanguageIds(server: ServerManifest): string[] {
  return server.languages ?? server.languageIds ?? [];
}

/**
 * Упорядоченные цепочки провайдеров по языку:
 * внешний LSP → встроенный провайдер → tree-sitter baseline.
 */
export class ProviderRegistry {
  private readonly chains = new Map<string, LanguageProvider[]>();
  private readonly providers = new Map<string, LanguageProvider>();

  constructor(
    private readonly ctx: ProviderContext,
    private readonly snapshot: LanguageRegistrySnapshot,
    packs: LoadedLanguagePack[],
  ) {
    const packById = new Map(packs.map((pack) => [pack.id, pack]));
    const settings = snapshot.settings ?? {};

    for (const language of snapshot.languages) {
      if (!language.enabled) continue;
      const pack = packById.get(language.packId);
      if (!pack) continue;
      const chain: LanguageProvider[] = [];
      for (const server of pack.manifest.servers ?? []) {
        const ids = serverLanguageIds(server);
        if (!ids.includes(language.id)) continue;
        const override = settings.languages?.servers?.[server.id];
        if (override?.enabled === false || server.enabled === false) continue;
        const provider = this.ensureProvider(pack, server, ids);
        if (provider) chain.push(provider);
      }
      if (language.treeSitter) {
        const baseline = this.ensureBaselineProvider(pack, snapshot);
        if (baseline) chain.push(baseline);
      }
      this.chains.set(language.id, chain);
    }
  }

  private ensureProvider(
    pack: LoadedLanguagePack,
    server: ServerManifest,
    languageIds: string[],
  ): LanguageProvider | null {
    const key = `${pack.id}:${server.id}`;
    const existing = this.providers.get(key);
    if (existing) return existing;
    const providerCtx: ProviderContext = {
      ...this.ctx,
      publishDiagnostics: (uri, diagnostics, version) =>
        this.ctx.publishDiagnostics(uri, diagnostics, version, key),
    };
    let provider: LanguageProvider | null = null;
    const providerType = server.provider ?? 'lsp';
    if (providerType === 'json') {
      provider = new JsonLanguageProvider(providerCtx, pack.id, server.id, languageIds);
    } else if (providerType === 'markdown') {
      provider = new MarkdownLanguageProvider(providerCtx, pack.id, server.id, languageIds);
    } else if (providerType === 'builtin') {
      return null;
    } else {
      const external = new ExternalLspProvider(providerCtx, pack.id, server, languageIds);
      const availability = external.checkAvailability();
      if (!availability.available) {
        external.status = 'missing';
        external.statusMessage = availability.reason;
        this.ctx.setStatus(
          pack.id,
          server.id,
          'missing',
          availability.reason,
          languageIds,
        );
      }
      provider = external;
    }
    if (provider) this.providers.set(key, provider);
    return provider;
  }

  private ensureBaselineProvider(
    pack: LoadedLanguagePack,
    snapshot: LanguageRegistrySnapshot,
  ): LanguageProvider | null {
    const key = `${pack.id}:baseline`;
    const existing = this.providers.get(key);
    if (existing) return existing;
    const descriptors = new Map<string, import('@dev-brain/language-core').TreeSitterDescriptor>();
    for (const language of snapshot.languages) {
      if (language.packId !== pack.id || !language.treeSitter || !language.enabled) continue;
      descriptors.set(language.id, language.treeSitter);
    }
    if (descriptors.size === 0) return null;
    const provider = new BaselineLanguageProvider(this.ctx, pack.id, descriptors);
    this.providers.set(key, provider);
    return provider;
  }

  getProviders(): LanguageProvider[] {
    return Array.from(this.providers.values());
  }

  getChain(languageId: string | null | undefined): LanguageProvider[] {
    if (!languageId) return [];
    return this.chains.get(languageId) ?? [];
  }

  getProvider(packId: string, serverId: string): LanguageProvider | undefined {
    return this.providers.get(`${packId}:${serverId}`);
  }

  /** Ленивый старт провайдеров языка при первом открытии документа. */
  activateLanguage(languageId: string): void {
    const maxServers = Math.max(
      1,
      Number(this.ctx.settings().languages?.maxConcurrentServers ?? 4) || 4,
    );
    for (const provider of this.getChain(languageId)) {
      if (provider.kind === 'external') {
        const activeExternal = this.getProviders().filter(
          (item) =>
            item.kind === 'external' &&
            (item.status === 'starting' || item.status === 'ready'),
        ).length;
        if (activeExternal >= maxServers && provider.status !== 'starting' && provider.status !== 'ready') {
          this.ctx.log(
            'warn',
            `Лимит одновременных языковых серверов (${maxServers}) достигнут — ${provider.providerKey} не запущен`,
          );
          continue;
        }
      }
      void provider.initialize().catch((error) => {
        this.ctx.log('error', `Не удалось инициализировать ${provider.providerKey}: ${String(error)}`);
      });
    }
  }

  /** Prewarm: заранее поднять серверы языка (например, vtsls при наличии tsconfig.json). */
  prewarm(languageId: string): void {
    this.activateLanguage(languageId);
  }

  notifyWatchedFiles(changes: Array<{ uri: string; type: number }>): void {
    for (const provider of this.providers.values()) {
      try {
        provider.didChangeWatchedFiles?.(changes);
      } catch {
        // провайдер мог ещё не инициализироваться
      }
    }
  }

  notifyConfigurationChanged(settings: import('@dev-brain/language-core').ProjectSettings): void {
    for (const provider of this.providers.values()) {
      try {
        provider.didChangeConfiguration?.(settings);
      } catch {
        // игнорируем
      }
    }
  }

  async shutdown(): Promise<void> {
    const providers = this.getProviders();
    this.providers.clear();
    this.chains.clear();
    await Promise.allSettled(providers.map((provider) => provider.shutdown()));
  }
}
