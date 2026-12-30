import { getEditorTheme, monaco } from '../monaco/setup';
import type * as Monaco from 'monaco-editor';
import type { LanguageRegistrySnapshot } from '@dev-brain/language-core';
import { getToken } from '@/shared/api/client';
import { getApiBaseUrl } from '@/shared/api/config';
import { editorModelService } from '../monaco/modelService';
import { useEditorStore } from '../store';
import { TextMateThemeMatcher } from './textmateTheme';

interface WorkerGrammarDef {
  scopeName: string;
  path: string;
  packId: string;
  language?: string;
  injectTo?: string[];
}

interface DocRecord {
  uri: string;
  languageId: string;
  scopeName: string;
  model: Monaco.editor.ITextModel;
  lines: string[];
  version: number;
  lineHashes: number[];
}

interface TokenState {
  hash: number;
  clone(): TokenState;
  equals(other: unknown): boolean;
}

function createState(hash: number): TokenState {
  const state: TokenState = {
    hash,
    clone: () => createState(state.hash),
    equals: (other: unknown) => Boolean(other) && (other as TokenState).hash === state.hash,
  };
  return state;
}

function rollHash(previous: number, line: string): number {
  let hash = (2166136261 ^ previous) >>> 0;
  for (let index = 0; index < line.length; index += 1) {
    hash ^= line.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  hash ^= 10;
  hash = Math.imul(hash, 16777619);
  return hash >>> 0;
}

const PLAIN_TOKENS: Monaco.languages.IToken[] = [{ startIndex: 0, scopes: 'source' }];

function cacheKey(languageId: string, hash: number) {
  return `${languageId}:${hash}`;
}

/**
 * Клиент TextMate-токенизации: грамматики и токенизация живут в Web Worker,
 * Monaco получает токены из кэша по хешу цепочки строк. При обновлении кэша
 * провайдер перерегистрируется, чтобы Monaco перерисовал модель.
 */
class TextMateTokenizationClient {
  private worker: Worker | null = null;
  private workerEpoch = 0;
  private snapshot: LanguageRegistrySnapshot | null = null;
  private grammars: WorkerGrammarDef[] = [];
  private readonly scopeByLanguage = new Map<string, string>();
  private readonly docs = new Map<string, DocRecord>();
  private readonly tokenCache = new Map<string, Monaco.languages.IToken[]>();
  private readonly registeredProviders = new Set<string>();
  private readonly providerDisposables = new Map<string, Monaco.IDisposable>();
  private readonly refreshTimers = new Map<string, number>();
  private readonly pendingRequests = new Set<number>();
  private requestSeq = 0;
  private configured = false;
  private themeName = '';
  private themeMatcher: TextMateThemeMatcher;

  constructor() {
    this.themeName = useEditorStore.getState().settings.theme;
    this.themeMatcher = new TextMateThemeMatcher(getEditorTheme(this.themeName));
    useEditorStore.subscribe((state) => {
      const nextTheme = state.settings.theme;
      if (nextTheme === this.themeName) return;
      this.handleThemeChanged(nextTheme);
    });
    try {
      monaco.editor.onDidChangeModelLanguage((event) => {
        const uri = event.model.uri.toString();
        if (!editorModelService.getMeta(uri)) return;
        this.docs.delete(uri);
        this.worker?.postMessage({ type: 'remove', docId: uri });
        this.trackModel(event.model, event.model.getLanguageId());
      });
    } catch (error) {
      console.warn('[textmate] Не удалось подписаться на смену языка модели', error);
    }
    editorModelService.onDidOpenModel(({ model, meta }) => {
      this.trackModel(model, meta.languageId);
    });
    editorModelService.onDidChangeContent(({ model }) => {
      const record = this.docs.get(model.uri.toString());
      if (!record) {
        this.trackModel(model, model.getLanguageId());
        return;
      }
      this.handleModelChanged(record, model);
    });
    editorModelService.onDidCloseModel((uri) => {
      this.docs.delete(uri);
      this.worker?.postMessage({ type: 'remove', docId: uri });
    });
  }

  configure(snapshot: LanguageRegistrySnapshot) {
    this.snapshot = snapshot;
    this.scopeByLanguage.clear();
    this.grammars = snapshot.grammars.map((grammar) => ({
      scopeName: grammar.scopeName,
      path: grammar.path,
      packId: grammar.packId,
      language: grammar.language,
      injectTo: grammar.injectTo,
    }));
    for (const language of snapshot.languages) {
      if (language.grammarScopeName) {
        this.scopeByLanguage.set(language.id, language.grammarScopeName);
      }
    }
    this.clearRefreshTimers();
    this.pendingRequests.clear();
    this.disposeProviders();
    this.tokenCache.clear();
    this.docs.clear();
    this.themeMatcher = new TextMateThemeMatcher(getEditorTheme(this.themeName));
    this.configured = true;
    this.spawnWorker();
    // Переиндексируем уже открытые модели.
    for (const { model, meta } of editorModelService.listModels()) {
      if (meta.binary || meta.truncated) continue;
      this.trackModel(model, meta.languageId);
    }
  }

  private handleThemeChanged(themeName: string) {
    this.themeName = themeName;
    this.themeMatcher = new TextMateThemeMatcher(getEditorTheme(themeName));
    this.tokenCache.clear();
    this.refreshAll();
  }

  private clearRefreshTimers() {
    for (const timer of this.refreshTimers.values()) window.clearTimeout(timer);
    this.refreshTimers.clear();
  }

  private disposeProviders() {
    for (const disposable of this.providerDisposables.values()) {
      try {
        disposable.dispose();
      } catch {
        // провайдер мог быть уже освобождён
      }
    }
    this.providerDisposables.clear();
    this.registeredProviders.clear();
  }

  private spawnWorker() {
    this.workerEpoch += 1;
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // воркер мог уже упасть
      }
    }
    const epoch = this.workerEpoch;
    let worker: Worker;
    try {
      worker = new Worker(new URL('./textmate.worker.ts', import.meta.url), { type: 'module' });
    } catch (error) {
      console.warn('[textmate] Не удалось создать воркер', error);
      this.worker = null;
      return;
    }
    this.worker = worker;
    worker.onmessage = (event: MessageEvent) => {
      if (epoch !== this.workerEpoch) return;
      this.handleWorkerMessage(event.data);
    };
    worker.onerror = (event) => {
      if (epoch !== this.workerEpoch) return;
      console.warn('[textmate] Воркер упал, перезапуск', event.message);
      this.pendingRequests.clear();
      this.tokenCache.clear();
      this.docs.clear();
      this.disposeProviders();
      window.setTimeout(() => {
        if (epoch !== this.workerEpoch || !this.configured) return;
        this.spawnWorker();
        for (const { model, meta } of editorModelService.listModels()) {
          if (meta.binary || meta.truncated) continue;
          this.trackModel(model, meta.languageId);
        }
      }, 300);
    };
    worker.postMessage({
      type: 'init',
      token: getToken() ?? '',
      grammars: this.grammars,
      apiBase: getApiBaseUrl(),
    });
  }

  private registerProviderForLanguage(languageId: string) {
    const language = this.snapshot?.languages.find((item) => item.id === languageId);
    const scopeName = language?.grammarScopeName;
    if (!language || !scopeName) return;
    try {
      if (!monaco.languages.getLanguages().some((item) => item.id === language.id)) return;
      const provider: Monaco.languages.TokensProvider = {
        getInitialState: () => createState(0) as unknown as Monaco.languages.IState,
        tokenize: (line: string, state) => {
          const previous = (state as unknown as TokenState)?.hash ?? 0;
          const nextHash = rollHash(previous, line);
          const tokens =
            this.tokenCache.get(cacheKey(languageId, nextHash)) ?? PLAIN_TOKENS;
          return { tokens, endState: createState(nextHash) as unknown as Monaco.languages.IState };
        },
      };
      const previous = this.providerDisposables.get(language.id);
      if (previous) {
        try {
          previous.dispose();
        } catch {
          // игнорируем
        }
        this.providerDisposables.delete(language.id);
        this.registeredProviders.delete(language.id);
      }
      const disposable = monaco.languages.setTokensProvider(language.id, provider);
      this.providerDisposables.set(language.id, disposable);
      this.registeredProviders.add(language.id);
    } catch (error) {
      console.warn(`[textmate] Не удалось зарегистрировать провайдер для ${language.id}`, error);
    }
  }

  private refreshLanguage(languageId: string) {
    if (!this.scopeByLanguage.has(languageId)) return;
    if (!this.registeredProviders.has(languageId)) {
      this.registerProviderForLanguage(languageId);
      return;
    }
    const existing = this.refreshTimers.get(languageId);
    if (existing) window.clearTimeout(existing);
    const timer = window.setTimeout(() => {
      this.refreshTimers.delete(languageId);
      this.registerProviderForLanguage(languageId);
    }, 16);
    this.refreshTimers.set(languageId, timer);
  }

  private trackModel(model: Monaco.editor.ITextModel, languageId: string) {
    if (!this.configured) return;
    const uri = model.uri.toString();
    const scopeName = this.scopeByLanguage.get(languageId);
    if (!scopeName) {
      this.docs.delete(uri);
      return;
    }
    const lines = model.getLinesContent();
    const record: DocRecord = {
      uri,
      languageId,
      scopeName,
      model,
      lines,
      version: model.getVersionId(),
      lineHashes: [],
    };
    this.docs.set(uri, record);
    this.requestTokenize(record, 0);
  }

  private handleModelChanged(record: DocRecord, model: Monaco.editor.ITextModel) {
    if (!this.configured) return;
    const nextLines = model.getLinesContent();
    if (
      nextLines.length === record.lines.length &&
      nextLines.every((line, index) => line === record.lines[index]) &&
      model.getVersionId() === record.version
    ) {
      return;
    }
    let firstChanged = 0;
    const max = Math.min(record.lines.length, nextLines.length);
    while (firstChanged < max && record.lines[firstChanged] === nextLines[firstChanged]) {
      firstChanged += 1;
    }
    const oldLength = record.lines.length;
    record.lines = nextLines;
    record.version = model.getVersionId();
    record.lineHashes.length = Math.min(record.lineHashes.length, firstChanged);
    if (firstChanged === oldLength && nextLines.length > oldLength) {
      // Просто дописали строки в конец.
    }
    this.requestTokenize(record, Math.max(0, firstChanged));
  }

  private requestTokenize(record: DocRecord, startLine: number) {
    if (!this.worker || !this.configured) return;
    const id = ++this.requestSeq;
    this.pendingRequests.add(id);
    this.worker.postMessage({
      type: 'tokenize',
      id,
      docId: record.uri,
      languageId: record.languageId,
      scopeName: record.scopeName,
      lines: record.lines,
      startLine,
      version: record.version,
    });
  }

  private handleWorkerMessage(message: any) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'ready') return;
    if (message.type === 'init-error') {
      console.warn('[textmate] Ошибка инициализации воркера:', message.message);
      return;
    }
    if (message.type === 'tokens') {
      this.pendingRequests.delete(message.id);
      if (!message.grammarAvailable || !Array.isArray(message.tokensByLine)) return;
      const record = this.docs.get(message.docId);
      if (!record || record.version !== message.version) return;
      const startLine = Math.max(0, Number(message.startLine) || 0);
      // Восстанавливаем цепочку хешей до startLine.
      let hash = 0;
      let prefixComplete = true;
      for (let index = 0; index < startLine; index += 1) {
        const line = record.lines[index] ?? '';
        const cached = record.lineHashes[index];
        hash = cached !== undefined ? cached : rollHash(hash, line);
        record.lineHashes[index] = hash;
        if (!this.tokenCache.has(cacheKey(record.languageId, hash))) prefixComplete = false;
      }
      if (!prefixComplete) {
        // Префикс документа ещё не раскрашен (например, первый ответ устарел
        // из-за быстрой правки или кэш был очищен) — пересчитаем документ целиком.
        this.requestTokenize(record, 0);
        return;
      }
      let any = false;
      const tokensByLine = message.tokensByLine as Array<Array<{ startIndex: number; scopes: string }>>;
      for (let offset = 0; offset < tokensByLine.length; offset += 1) {
        const lineIndex = startLine + offset;
        if (lineIndex >= record.lines.length) break;
        hash = rollHash(hash, record.lines[lineIndex]);
        record.lineHashes[lineIndex] = hash;
        const lineTokens = tokensByLine[offset].map((token) => ({
          startIndex: token.startIndex,
          scopes: this.themeMatcher.matchScopeString(token.scopes || ''),
        }));
        this.tokenCache.set(cacheKey(record.languageId, hash), lineTokens);
        any = true;
        if (this.tokenCache.size > 120000) {
          this.tokenCache.clear();
        }
      }
      if (any) this.refreshLanguage(record.languageId);
    }
  }

  /** Принудительная ревалидация всех моделей (например, после смены грамматик). */
  refreshAll() {
    for (const { model, meta } of editorModelService.listModels()) {
      if (meta.binary || meta.truncated) continue;
      this.trackModel(model, meta.languageId);
    }
  }

  dispose() {
    this.configured = false;
    this.workerEpoch += 1;
    this.worker?.terminate();
    this.worker = null;
    this.docs.clear();
    this.tokenCache.clear();
    this.pendingRequests.clear();
    this.clearRefreshTimers();
    this.disposeProviders();
  }
}

export const textMateClient = new TextMateTokenizationClient();
