import { monaco, applyEditorTheme } from '../monaco/setup';
import type * as Monaco from 'monaco-editor';
import type { LanguageRegistrySnapshot, ProjectSettings } from '@dev-brain/language-core';
import { getToken } from '@/shared/api/client';
import { apiUrl } from '@/shared/api/config';
import { useEditorStore } from '../store';
import { registerColorPreview } from './colorPreview';
import { parseJsonc } from './parseJsonc';

interface SnippetDef {
  prefix?: string | string[];
  body?: string | string[];
  description?: string | string[];
  scope?: string;
}

const assetCache = new Map<string, Promise<any>>();
const registeredLanguages = new Set<string>();
const snippetProviders = new Set<string>();
const snippetItemsByLanguage = new Map<string, Monaco.languages.CompletionItem[]>();

async function fetchAsset(packId: string, assetPath: string): Promise<any> {
  const key = `${packId}:${assetPath}`;
  const cached = assetCache.get(key);
  if (cached) return cached;
  const promise = (async () => {
    const encoded = assetPath
      .split('/')
      .filter(Boolean)
      .map((part) => encodeURIComponent(part))
      .join('/');
    const response = await fetch(
      apiUrl(`/api/language-packs/${encodeURIComponent(packId)}/assets/${encoded}`),
      {
        headers: getToken() ? { Authorization: `Bearer ${getToken()}` } : {},
      },
    );
    if (!response.ok) throw new Error(`HTTP ${response.status} для ${assetPath}`);
    const text = await response.text();
    return parseJsonc(text);
  })();
  assetCache.set(key, promise);
  try {
    return await promise;
  } catch (error) {
    assetCache.delete(key);
    throw error;
  }
}

function toRegex(value: unknown): RegExp | undefined {
  if (!value) return undefined;
  if (value instanceof RegExp) return value;
  let source: string;
  let flags: string | undefined;
  if (typeof value === 'string') {
    source = value;
  } else if (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { pattern?: unknown }).pattern === 'string'
  ) {
    // В language-configuration.json VS Code регулярки задаются объектом { pattern, flags }.
    source = (value as { pattern: string }).pattern;
    const rawFlags = (value as { flags?: unknown }).flags;
    if (typeof rawFlags === 'string') flags = rawFlags;
  } else {
    return undefined;
  }
  try {
    return flags ? new RegExp(source, flags) : new RegExp(source);
  } catch {
    return undefined;
  }
}

export function normalizeLanguageConfiguration(raw: any): Monaco.languages.LanguageConfiguration {
  const config: any = {};
  if (!raw || typeof raw !== 'object') return config;
  if (raw.comments?.lineComment || raw.comments?.blockComment) {
    config.comments = {
      lineComment: raw.comments.lineComment,
      blockComment: Array.isArray(raw.comments.blockComment)
        ? [String(raw.comments.blockComment[0]), String(raw.comments.blockComment[1])]
        : undefined,
    };
  }
  if (Array.isArray(raw.brackets)) {
    config.brackets = raw.brackets
      .filter((item: any) => Array.isArray(item) && item.length >= 2)
      .map((item: any) => [String(item[0]), String(item[1])] as [string, string]);
  }
  if (Array.isArray(raw.autoClosingPairs)) {
    config.autoClosingPairs = raw.autoClosingPairs
      .map((pair: any) => {
        if (Array.isArray(pair)) return { open: String(pair[0]), close: String(pair[1]) };
        if (pair && typeof pair === 'object' && typeof pair.open === 'string') {
          return {
            open: pair.open,
            close: pair.close !== undefined ? String(pair.close) : undefined,
            notIn: Array.isArray(pair.notIn) ? pair.notIn.map(String) : undefined,
          };
        }
        return null;
      })
      .filter(Boolean);
  }
  if (Array.isArray(raw.surroundingPairs)) {
    config.surroundingPairs = raw.surroundingPairs
      .map((pair: any) => {
        if (Array.isArray(pair)) return { open: String(pair[0]), close: String(pair[1]) };
        if (pair && typeof pair === 'object' && typeof pair.open === 'string') {
          return { open: pair.open, close: String(pair.close ?? '') };
        }
        return null;
      })
      .filter(Boolean);
  }
  if (raw.autoCloseBefore) config.autoCloseBefore = String(raw.autoCloseBefore);
  const wordPattern = toRegex(raw.wordPattern);
  if (wordPattern) config.wordPattern = wordPattern;
  if (raw.indentationRules && typeof raw.indentationRules === 'object') {
    config.indentationRules = {
      increaseIndentPattern: toRegex(raw.indentationRules.increaseIndentPattern) ?? /$^/,
      decreaseIndentPattern: toRegex(raw.indentationRules.decreaseIndentPattern) ?? /$^/,
      indentNextLinePattern: toRegex(raw.indentationRules.indentNextLinePattern),
      unIndentedLinePattern: toRegex(raw.indentationRules.unIndentedLinePattern),
    };
  }
  if (Array.isArray(raw.onEnterRules)) {
    config.onEnterRules = raw.onEnterRules
      .map((rule: any) => {
        const beforeText = toRegex(rule?.beforeText);
        if (!beforeText) return null;
        const action = rule.action ?? {};
        return {
          beforeText,
          afterText: toRegex(rule.afterText),
          previousLineText: toRegex(rule.previousLineText),
          action: {
            indent: action.indent ?? 'none',
            appendText: action.appendText,
            removeText: action.removeText,
          },
        };
      })
      .filter(Boolean) as Monaco.languages.LanguageConfiguration['onEnterRules'];
  }
  if (raw.folding && typeof raw.folding === 'object') {
    config.folding = {
      offSide: Boolean(raw.folding.offSide),
      markers: raw.folding.markers
        ? {
            start: toRegex(raw.folding.markers.start) ?? /$^/,
            end: toRegex(raw.folding.markers.end) ?? /$^/,
          }
        : undefined,
    };
  }
  return config as Monaco.languages.LanguageConfiguration;
}

function registerLanguage(language: LanguageRegistrySnapshot['languages'][number], config: Monaco.languages.LanguageConfiguration | null) {
  const existing = monaco.languages.getLanguages().some((item) => item.id === language.id);
  if (!registeredLanguages.has(language.id)) {
    registeredLanguages.add(language.id);
  }
  try {
    monaco.languages.register({
      id: language.id,
      aliases: language.aliases,
      extensions: language.extensions,
      filenames: language.filenames,
      mimetypes: language.mimetypes,
    });
  } catch {
    // язык уже мог быть зарегистрирован
  }
  if (config) {
    try {
      monaco.languages.setLanguageConfiguration(language.id, config);
    } catch (error) {
      console.warn(`[languages] Конфигурация языка ${language.id}`, error);
    }
  }
  void existing;
}

function parseSnippets(raw: any, languageId: string): Monaco.languages.CompletionItem[] {
  const items: Monaco.languages.CompletionItem[] = [];
  if (!raw || typeof raw !== 'object') return items;
  for (const [name, value] of Object.entries<SnippetDef>(raw)) {
    if (!value || typeof value !== 'object') continue;
    const prefix = Array.isArray(value.prefix) ? value.prefix[0] : value.prefix;
    const body = Array.isArray(value.body) ? value.body.join('\n') : value.body;
    if (!body) continue;
    if (value.scope) {
      const scopes = String(value.scope).split(',').map((scope) => scope.trim());
      if (!scopes.includes(languageId) && !scopes.includes('global')) continue;
    }
    const insertText = String(body);
    items.push({
      label: prefix ? String(prefix) : name,
      kind: monaco.languages.CompletionItemKind.Snippet,
      insertText,
      insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
      detail: name,
      documentation:
        typeof value.description === 'string'
          ? value.description
          : Array.isArray(value.description)
            ? value.description.join('\n')
            : undefined,
      sortText: `zz_snippet_${name}`,
      range: new monaco.Range(1, 1, 1, 1),
    });
  }
  return items;
}

function collectWordSuggestions(
  model: Monaco.editor.ITextModel,
  position: Monaco.Position,
): Monaco.languages.CompletionItem[] {
  const word = model.getWordUntilPosition(position);
  const prefix = word.word;
  if (!prefix || prefix.length < 1) return [];
  const range = new monaco.Range(
    position.lineNumber,
    word.startColumn,
    position.lineNumber,
    word.endColumn,
  );
  const words = new Set<string>();
  const lineCount = Math.min(model.getLineCount(), 4000);
  const wordRegex = /[A-Za-z_$][A-Za-z0-9_$]{2,}/g;
  for (let lineNumber = 1; lineNumber <= lineCount; lineNumber += 1) {
    const line = model.getLineContent(lineNumber);
    let match: RegExpExecArray | null;
    wordRegex.lastIndex = 0;
    while ((match = wordRegex.exec(line)) !== null) {
      const token = match[0];
      if (token !== prefix && token.toLowerCase().startsWith(prefix.toLowerCase())) {
        words.add(token);
      }
      if (words.size >= 200) break;
    }
    if (words.size >= 200) break;
  }
  return Array.from(words)
    .sort()
    .map((token) => ({
      label: token,
      kind: monaco.languages.CompletionItemKind.Text,
      insertText: token,
      range,
      sortText: `zz_word_${token}`,
    }));
}

function registerSnippetProvider(languageId: string) {
  if (snippetProviders.has(languageId)) return;
  snippetProviders.add(languageId);
  monaco.languages.registerCompletionItemProvider(languageId, {
    triggerCharacters: [],
    provideCompletionItems(model, position) {
      const snapshot = useEditorStateSnapshot();
      const language = snapshot?.languages.find((item) => item.id === languageId);
      const suggestions: Monaco.languages.CompletionItem[] = [];
      const word = model.getWordUntilPosition(position);
      const range = new monaco.Range(
        position.lineNumber,
        word.startColumn,
        position.lineNumber,
        word.endColumn,
      );
      const items = snippetItemsByLanguage.get(languageId) ?? [];
      for (const item of items) {
        suggestions.push({ ...item, range });
      }
      if (!language?.capabilities.completion) {
        suggestions.push(...collectWordSuggestions(model, position));
      }
      return { suggestions } as Monaco.languages.CompletionList;
    },
  });
}

let snapshotGetter: () => LanguageRegistrySnapshot | null = () => null;
function useEditorStateSnapshot() {
  return snapshotGetter();
}

const registeredProviderLanguages = new Set<string>();

/**
 * Регистрирует языки, их конфигурации, сниппеты, word-completion и тему
 * по снапшоту реестра. Полностью декларативно: никакой логики под язык.
 */
export async function registerLanguageFeatures(
  snapshot: LanguageRegistrySnapshot,
  getSnapshot: () => LanguageRegistrySnapshot | null,
): Promise<void> {
  snapshotGetter = getSnapshot;
  applyEditorTheme(useEditorStore.getState().settings.theme);
  const configs = await Promise.all(
    snapshot.languages.map(async (language) => {
      if (!language.configurationPath) return { language, config: null };
      try {
        const raw = await fetchAsset(language.packId, language.configurationPath);
        return { language, config: normalizeLanguageConfiguration(raw) };
      } catch (error) {
        console.warn(`[languages] Не удалось загрузить конфигурацию ${language.id}`, error);
        return { language, config: null };
      }
    }),
  );

  const snippetJobs: Array<Promise<void>> = [];
  snippetItemsByLanguage.clear();
  const snippetCache = new Map<string, Promise<any>>();
  for (const snippet of snapshot.snippets) {
    const key = `${snippet.packId}:${snippet.path}`;
    let promise = snippetCache.get(key);
    if (!promise) {
      promise = fetchAsset(snippet.packId, snippet.path);
      snippetCache.set(key, promise);
    }
    snippetJobs.push(
      promise
        .then((raw) => {
          const language = snapshot.languages.find((item) => item.id === snippet.language);
          if (!language || !language.enabled) return;
          const items = parseSnippets(raw, snippet.language);
          snippetItemsByLanguage.set(snippet.language, items);
        })
        .catch((error) => {
          console.warn(`[languages] Сниппеты ${snippet.path}`, error);
        }),
    );
  }
  await Promise.all(snippetJobs);

  for (const { language, config } of configs) {
    if (!language.enabled) continue;
    registerLanguage(language, config);
    registerColorPreview(language.id);
    registerSnippetProvider(language.id);
    registeredProviderLanguages.add(language.id);
    if (language.treeSitter && !language.capabilities.symbols) {
      // baseline-возможности включены в capabilities на сервере
    }
  }
}

export function onLanguageSettingsChanged(settingsUpdate: { semanticHighlighting?: boolean; inlayHints?: boolean }) {
  const editor = useEditorStore.getState();
  const patch = {
    ...(settingsUpdate.semanticHighlighting !== undefined
      ? { semanticHighlighting: settingsUpdate.semanticHighlighting }
      : {}),
    ...(settingsUpdate.inlayHints !== undefined ? { inlayHints: settingsUpdate.inlayHints } : {}),
  };
  if (Object.keys(patch).length > 0) editor.updateSettings(patch);
}

export function projectSettingsToLocal(prefs: ProjectSettings | undefined) {
  if (!prefs?.languages) return;
  onLanguageSettingsChanged({
    semanticHighlighting: prefs.languages.semanticHighlighting,
    inlayHints: prefs.languages.inlayHints,
  });
}
