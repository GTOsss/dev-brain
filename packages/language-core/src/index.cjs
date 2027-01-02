'use strict';

/**
 * @dev-brain/language-core
 *
 * Общие контракты языкового интеллекта. Пакет сознательно написан на чистом JS
 * с ручными d.ts, чтобы одинаково работать и в CommonJS (NestJS), и в ESM/Vite
 * без обязательной стадии сборки. Типы и схемы считаются частью контракта.
 */

const { z } = require('zod');

const LANGUAGE_CORE_PROTOCOL_VERSION = '1.0.0';
const CURRENT_ENGINE_VERSION = '1.0.0';

const CUSTOM_NOTIFICATIONS = Object.freeze({
  languageStatus: 'dev-brain/languageStatus',
  registryChanged: 'dev-brain/registryChanged',
  fileChanged: 'dev-brain/fileChanged',
  settingsChanged: 'dev-brain/settingsChanged',
  logMessage: 'dev-brain/logMessage',
});

const CUSTOM_REQUESTS = Object.freeze({
  refreshRegistry: 'dev-brain/refreshRegistry',
});

const CAPABILITY_KEYS = Object.freeze([
  'highlight',
  'diagnostics',
  'completion',
  'hover',
  'signatureHelp',
  'definition',
  'references',
  'rename',
  'codeActions',
  'formatting',
  'semanticTokens',
  'inlayHints',
  'folding',
  'symbols',
  'workspaceSymbols',
  'documentLinks',
  'codeLens',
  'selectionRange',
  'linkedEditing',
  'callHierarchy',
  'typeHierarchy',
]);

const EMPTY_CAPABILITIES = Object.freeze(
  Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, false])),
);

/**
 * Каноническая легенда semantic tokens — суперсет из vscode-languageserver-protocol.
 * Шлюз всегда объявляет её клиенту; ответы провайдеров ремапятся в неё.
 */
const SEMANTIC_TOKEN_TYPES = Object.freeze([
  'namespace',
  'type',
  'class',
  'enum',
  'interface',
  'struct',
  'typeParameter',
  'parameter',
  'variable',
  'property',
  'enumMember',
  'event',
  'function',
  'method',
  'macro',
  'keyword',
  'modifier',
  'comment',
  'string',
  'number',
  'regexp',
  'operator',
  'decorator',
  'label',
]);

const SEMANTIC_TOKEN_MODIFIERS = Object.freeze([
  'declaration',
  'definition',
  'readonly',
  'static',
  'deprecated',
  'abstract',
  'async',
  'modification',
  'documentation',
  'defaultLibrary',
]);

const semanticTokenTypes = Object.freeze({
  namespace: 'namespace',
  type: 'type',
  class: 'class',
  enum: 'enum',
  interface: 'interface',
  struct: 'struct',
  typeParameter: 'typeParameter',
  parameter: 'parameter',
  variable: 'variable',
  property: 'property',
  enumMember: 'enumMember',
  event: 'event',
  function: 'function',
  method: 'method',
  macro: 'macro',
  keyword: 'keyword',
  modifier: 'modifier',
  comment: 'comment',
  string: 'string',
  number: 'number',
  regexp: 'regexp',
  operator: 'operator',
  decorator: 'decorator',
  label: 'label',
});

const semanticTokenModifiers = Object.freeze({
  declaration: 'declaration',
  definition: 'definition',
  readonly: 'readonly',
  static: 'static',
  deprecated: 'deprecated',
  abstract: 'abstract',
  async: 'async',
  modification: 'modification',
  documentation: 'documentation',
  defaultLibrary: 'defaultLibrary',
});

const languageConfigurationSchema = z
  .object({
    comments: z
      .object({
        lineComment: z.string().optional(),
        blockComment: z.tuple([z.string(), z.string()]).optional(),
      })
      .partial()
      .optional(),
    brackets: z.array(z.tuple([z.string(), z.string()])).optional(),
    autoClosingPairs: z.array(z.any()).optional(),
    surroundingPairs: z.array(z.any()).optional(),
    autoCloseBefore: z.string().optional(),
    wordPattern: z.string().optional(),
    indentationRules: z.any().optional(),
    onEnterRules: z.array(z.any()).optional(),
    folding: z.any().optional(),
    colorizeBrackets: z.boolean().optional(),
  })
  .passthrough();

const treeSitterSchema = z.object({
  grammar: z.string().min(1),
  tags: z.string().optional(),
  folding: z.string().optional(),
  highlights: z.string().optional(),
  language: z.string().optional(),
});

const docsSchema = z.object({
  directory: z.string().optional(),
  include: z.array(z.string()).optional(),
});

const languageSchema = z.object({
  id: z.string().min(1).regex(/^[a-zA-Z0-9_+.-]+$/),
  aliases: z.array(z.string()).optional(),
  extensions: z.array(z.string()).optional(),
  filenames: z.array(z.string()).optional(),
  filenamePatterns: z.array(z.string()).optional(),
  firstLine: z.string().optional(),
  mimetypes: z.array(z.string()).optional(),
  configuration: z.string().optional(),
  grammar: z.string().optional(),
  snippets: z.array(z.string()).optional(),
  treeSitter: treeSitterSchema.optional(),
  docs: docsSchema.optional(),
  comments: z
    .object({
      lineComment: z.string().optional(),
      blockComment: z.tuple([z.string(), z.string()]).optional(),
    })
    .optional(),
  embeddedLanguages: z.record(z.string()).optional(),
  color: z.string().optional(),
});

const grammarSchema = z.object({
  language: z.string().optional(),
  scopeName: z.string().min(1),
  path: z.string().min(1),
  embeddedLanguages: z.record(z.string()).optional(),
  injectTo: z.array(z.string()).optional(),
  tokenTypes: z.record(z.string()).optional(),
});

const snippetSchema = z.object({
  language: z.string().min(1),
  path: z.string().min(1),
});

const serverSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  languages: z.array(z.string().min(1)).optional(),
  languageIds: z.array(z.string().min(1)).optional(),
  command: z.string().min(1),
  provider: z.string().optional(),
  capabilities: z.array(z.string()).optional(),
  args: z.array(z.string()).optional(),
  transport: z.literal('stdio').optional(),
  rootMarkers: z.array(z.string()).optional(),
  defaultSettings: z.any().optional(),
  initializationOptions: z.any().optional(),
  required: z.boolean().optional(),
  bundled: z.boolean().optional(),
  npm: z.string().optional(),
  modulePath: z.string().optional(),
  enabled: z.boolean().optional(),
  env: z.record(z.string()).optional(),
});

const packSchema = z.object({
  id: z.string().min(1).regex(/^[a-zA-Z0-9_.-]+$/),
  name: z.string().min(1),
  version: z.string().min(1),
  description: z.string().optional(),
  engine: z.string().min(1),
  languages: z.array(languageSchema).min(1),
  grammars: z.array(grammarSchema).optional(),
  snippets: z.array(snippetSchema).optional(),
  servers: z.array(serverSchema).optional(),
  docs: z.any().optional(),
  themes: z.any().optional(),
});

const viewModeSchema = z.enum(['all', 'spec', 'tasks']);
const aiSessionsViewModeSchema = z.enum(['attention', 'all', 'archive']);
const markdownPreviewModeSchema = z.enum(['editor', 'split', 'preview']);

const editorSettingsSchema = z
  .object({
    theme: z.enum(['dev-brain-dark', 'dev-brain-contrast']).optional(),
    fontSize: z.number().min(8).max(48).optional(),
    lineHeight: z.number().min(10).max(96).optional(),
    fontFamily: z.string().optional(),
    tabSize: z.number().int().min(1).max(16).optional(),
    insertSpaces: z.boolean().optional(),
    minimap: z.boolean().optional(),
    wordWrapByLanguage: z.record(z.boolean()).optional(),
    bracketPairColorization: z.boolean().optional(),
    guides: z.boolean().optional(),
    stickyScroll: z.boolean().optional(),
    semanticHighlighting: z.boolean().optional(),
    inlayHints: z.boolean().optional(),
    formatOnSave: z.boolean().optional(),
    codeActionsOnSave: z.boolean().optional(),
    largeFileThreshold: z.number().int().positive().optional(),
    markdownPreviewMode: markdownPreviewModeSchema.optional(),
    markdownScrollSync: z.boolean().optional(),
  })
  .passthrough();

const workspaceSettingsSchema = z
  .object({
    autoScroll: z.boolean().optional(),
    rawTools: z.boolean().optional(),
    fullWidth: z.boolean().optional(),
    blockHeightUnlimited: z.boolean().optional(),
    alwaysOpenActions: z.boolean().optional(),
    focusZoneHighlight: z.boolean().optional(),
    sidebarWidths: z
      .object({
        explorer: z.number().optional(),
        ai: z.number().optional(),
        commit: z.number().optional(),
        tasks: z.number().optional(),
        history: z.number().optional(),
      })
      .passthrough()
      .optional(),
    specPickerWidth: z.number().optional(),
    tasksSidebarView: viewModeSchema.optional(),
    tasksMainView: z.enum(['tasks', 'spec']).optional(),
    specPickerView: viewModeSchema.optional(),
    aiSessionsView: aiSessionsViewModeSchema.optional(),
  })
  .passthrough();

const taskTypeSchema = z.enum([
  'feat',
  'fix',
  'docs',
  'chore',
  'refactor',
  'perf',
  'test',
  'style',
  'build',
  'ci',
  'revert',
]);

// Невалидные значения настроек новой задачи отбрасываются по одному (.catch),
// чтобы опечатка в settings.json не ломала валидацию файла и создание задач.
const taskDefaultsSchema = z
  .object({
    status: z.enum(['draft', 'ready', 'done']).optional().catch(undefined),
    priority: z.number().int().min(1).max(10).optional().catch(undefined),
    worktree: z.boolean().optional().catch(undefined),
    type: taskTypeSchema.optional().catch(undefined),
    scope: z
      .string()
      .max(40)
      .regex(/^[a-z0-9._-]+$/)
      .nullable()
      .optional()
      .catch(undefined),
    body: z.string().max(20000).optional().catch(undefined),
  })
  .passthrough()
  .optional();

const tasksSettingsSchema = z
  .object({
    sort: z
      .enum(['created', 'updated', 'priority'])
      .optional()
      .catch(undefined),
    statusFilter: z
      .preprocess((value) => {
        const statuses = ['draft', 'ready', 'in-progress', 'done'];
        if (typeof value === 'string') {
          if (value === 'all') return [];
          return statuses.includes(value) ? [value] : undefined;
        }
        if (Array.isArray(value)) {
          const result = [];
          for (const item of value) {
            if (typeof item === 'string' && statuses.includes(item) && !result.includes(item)) {
              result.push(item);
            }
          }
          return result;
        }
        return undefined;
      }, z.array(z.enum(['draft', 'ready', 'in-progress', 'done'])))
      .optional()
      .catch(undefined),
    defaults: taskDefaultsSchema,
  })
  .passthrough();

const specSettingsSchema = z
  .object({
    viewMode: markdownPreviewModeSchema.optional(),
  })
  .passthrough();

const gitSettingsSchema = z
  .object({
    commitViewMode: z.enum(['tree', 'flat']).optional(),
    worktreeCommitMessageTemplate: z.string().min(1).max(500).optional(),
  })
  .passthrough();

const projectSettingsSchema = z
  .object({
    files: z
      .object({
        associations: z.record(z.string()).optional(),
        watcherExclude: z.array(z.string()).optional(),
      })
      .passthrough()
      .optional(),
    languages: z
      .object({
        semanticHighlighting: z.boolean().optional(),
        inlayHints: z.boolean().optional(),
        formatOnSave: z.boolean().optional(),
        codeActionsOnSave: z.boolean().optional(),
        largeFileThreshold: z.number().int().positive().optional(),
        logLevel: z.enum(['off', 'error', 'info', 'debug', 'trace']).optional(),
        prewarmTypeScript: z.boolean().optional(),
        maxConcurrentServers: z.number().int().positive().optional(),
        disabledPacks: z.array(z.string()).optional(),
        enabledPacks: z.array(z.string()).optional(),
        packs: z.record(z.boolean()).optional(),
        servers: z.record(z.any()).optional(),
      })
      .passthrough()
      .optional(),
    json: z
      .object({
        schemas: z
          .array(
            z
              .object({
                fileMatch: z.array(z.string()).optional(),
                url: z.string(),
                schema: z.any().optional(),
              })
              .passthrough(),
          )
          .optional(),
        schemaDownload: z.object({ enable: z.boolean().optional() }).passthrough().optional(),
        validate: z.boolean().optional(),
        format: z.boolean().optional(),
      })
      .passthrough()
      .optional(),
    markdown: z
      .object({
        validateLinks: z.boolean().optional(),
        suggestPaths: z.boolean().optional(),
      })
      .passthrough()
      .optional(),
    typescript: z.object({}).passthrough().optional(),
    editor: editorSettingsSchema.optional(),
    workspace: workspaceSettingsSchema.optional(),
    tasks: tasksSettingsSchema.optional(),
    spec: specSettingsSchema.optional(),
    git: gitSettingsSchema.optional(),
  })
  .passthrough();

function validateProjectSettings(raw) {
  const result = projectSettingsSchema.safeParse(raw ?? {});
  if (result.success) return { ok: true, value: result.data };
  return {
    ok: false,
    errors: result.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    })),
  };
}

const DEFAULT_ENGINE = `>=${CURRENT_ENGINE_VERSION}`;

function parseVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(String(value || '').trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersions(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

/** Простая проверка совместимости engine с текущей версией протокола. */
function isEngineCompatible(engine, currentVersion = CURRENT_ENGINE_VERSION) {
  const current = parseVersion(currentVersion);
  if (!current) return true;
  const raw = String(engine || '').trim();
  if (!raw || raw === '*') return true;
  const currentParts = current;
  // Поддерживаем набор диапазонов через || и основные операторы.
  return raw.split('||').some((part) => {
    const range = part.trim();
    if (!range || range === '*') return true;
    const match = /^(>=|<=|>|<|=|\^|~)?\s*v?(\d+\.\d+\.\d+)$/.exec(range);
    if (!match) return false;
    const op = match[1] || '=';
    const target = parseVersion(match[2]);
    if (!target) return false;
    const cmp = compareVersions(currentParts, target);
    switch (op) {
      case '>=':
        return cmp >= 0;
      case '<=':
        return cmp <= 0;
      case '>':
        return cmp > 0;
      case '<':
        return cmp < 0;
      case '^':
        return currentParts[0] === target[0] && cmp >= 0;
      case '~':
        return currentParts[0] === target[0] && currentParts[1] === target[1] && cmp >= 0;
      default:
        return cmp === 0;
    }
  });
}

function validatePackManifest(raw) {
  const result = packSchema.safeParse(raw);
  if (result.success) {
    return { ok: true, value: result.data };
  }
  return {
    ok: false,
    errors: result.error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    })),
  };
}

const languageAliases = new Map();
function registerLanguageAlias(alias, languageId) {
  if (alias) languageAliases.set(String(alias).toLowerCase(), languageId);
}
function resolveLanguageAlias(value) {
  if (!value) return null;
  const key = String(value).toLowerCase();
  return languageAliases.get(key) || null;
}

function escapeRegex(value) {
  return value.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

function globToRegExp(pattern) {
  let p = String(pattern || '').replace(/\\/g, '/');
  if (!p) return /^$/;
  let out = '';
  for (let i = 0; i < p.length; i += 1) {
    const ch = p[i];
    if (ch === '*') {
      if (p[i + 1] === '*') {
        i += 1;
        if (p[i + 1] === '/') {
          i += 1;
          out += '(?:.*/)?';
        } else {
          out += '.*';
        }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else if (ch === '{') {
      const close = p.indexOf('}', i);
      if (close !== -1) {
        const options = p
          .slice(i + 1, close)
          .split(',')
          .map((item) => escapeRegex(item.trim()).replace(/\*/g, '[^/]*'))
          .join('|');
        out += `(?:${options})`;
        i = close;
      } else {
        out += '\\{';
      }
    } else {
      out += escapeRegex(ch);
    }
  }
  return new RegExp(`^${out}$`, 'i');
}

function normalizePath(value) {
  return String(value || '').replace(/\\/g, '/');
}

function basenameOf(normalized) {
  const index = normalized.lastIndexOf('/');
  return index === -1 ? normalized : normalized.slice(index + 1);
}

function matchAssociation(pattern, normalizedPath, basename) {
  const raw = String(pattern || '').replace(/\\/g, '/');
  if (!raw) return false;
  if (raw.includes('/') || raw.includes('**')) {
    return globToRegExp(raw).test(normalizedPath);
  }
  return globToRegExp(raw).test(basename);
}

/**
 * Общая функция определения языка по реестру.
 * Порядок: files.associations → filenames → extensions → filenamePatterns → firstLine.
 *
 * registry: { languages: LanguageDto[] }
 * settings: { files?: { associations?: Record<string,string> } }
 */
function detectLanguage(registry, input) {
  const { path: filePath, firstLine, settings } = input || {};
  const normalized = normalizePath(filePath || '');
  const basename = basenameOf(normalized);
  const languages = Array.isArray(registry?.languages) ? registry.languages : [];
  const enabled = languages.filter((lang) => lang && lang.enabled !== false);
  const byId = new Map(enabled.map((lang) => [lang.id, lang]));
  const aliasMap = new Map();
  for (const lang of enabled) {
    aliasMap.set(lang.id.toLowerCase(), lang.id);
    for (const alias of lang.aliases || []) aliasMap.set(String(alias).toLowerCase(), lang.id);
  }

  const associations = settings?.files?.associations;
  if (associations && typeof associations === 'object') {
    for (const [pattern, target] of Object.entries(associations)) {
      if (!target) continue;
      const targetId = aliasMap.get(String(target).toLowerCase());
      if (!targetId) continue;
      if (matchAssociation(pattern, normalized, basename)) {
        const lang = byId.get(targetId);
        if (lang) return { languageId: lang.id, source: 'association' };
      }
    }
  }

  // filenames (точное имя, регистронезависимо)
  for (const lang of enabled) {
    for (const name of lang.filenames || []) {
      if (String(name).toLowerCase() === basename.toLowerCase()) {
        return { languageId: lang.id, source: 'filename' };
      }
    }
  }

  // extensions (самое длинное совпадение)
  let bestExtensionMatch = null;
  for (const lang of enabled) {
    for (const ext of lang.extensions || []) {
      if (!ext) continue;
      const suffix = ext.startsWith('.') ? ext : `.${ext}`;
      if (basename.toLowerCase().endsWith(suffix.toLowerCase())) {
        if (!bestExtensionMatch || suffix.length > bestExtensionMatch.length) {
          bestExtensionMatch = { languageId: lang.id, length: suffix.length };
        }
      }
    }
  }
  if (bestExtensionMatch) {
    return { languageId: bestExtensionMatch.languageId, source: 'extension' };
  }

  // filenamePatterns
  for (const lang of enabled) {
    for (const pattern of lang.filenamePatterns || []) {
      if (matchAssociation(pattern, normalized, basename)) {
        return { languageId: lang.id, source: 'pattern' };
      }
    }
  }

  // firstLine
  const line = typeof firstLine === 'string' ? firstLine.split(/\r?\n/)[0] : '';
  if (line) {
    for (const lang of enabled) {
      if (!lang.firstLine) continue;
      try {
        if (new RegExp(lang.firstLine).test(line)) {
          return { languageId: lang.id, source: 'firstLine' };
        }
      } catch {
        // некорректная регулярка языка не должна ломать детект
      }
    }
  }

  return { languageId: null, source: 'none' };
}

function emptyCapabilities() {
  return { ...EMPTY_CAPABILITIES };
}

function capabilitiesFromFlags(flags) {
  return { ...EMPTY_CAPABILITIES, ...(flags || {}) };
}

function mergeCapabilities(...items) {
  const merged = emptyCapabilities();
  for (const item of items) {
    if (!item) continue;
    for (const key of CAPABILITY_KEYS) {
      if (item[key]) merged[key] = true;
    }
  }
  return merged;
}

/**
 * Ремап semantic tokens из легенды провайдера в каноническую легенду шлюза.
 * data — плоский массив [deltaLine, deltaStart, length, tokenType, tokenModifiers, ...].
 */
function remapSemanticTokens(data, providerLegend) {
  if (!Array.isArray(data) || data.length === 0) return [];
  if (!providerLegend || !Array.isArray(providerLegend.tokenTypes)) return data.slice();
  const typeMap = providerLegend.tokenTypes.map((type) => {
    const index = SEMANTIC_TOKEN_TYPES.indexOf(type);
    return index === -1 ? 0 : index;
  });
  const modifierMap = (providerLegend.tokenModifiers || []).map((modifier) => {
    const index = SEMANTIC_TOKEN_MODIFIERS.indexOf(modifier);
    return index === -1 ? -1 : index;
  });
  const out = new Array(data.length);
  for (let i = 0; i + 4 < data.length; i += 5) {
    out[i] = data[i];
    out[i + 1] = data[i + 1];
    out[i + 2] = data[i + 2];
    const typeIndex = data[i + 3];
    out[i + 3] = typeMap[typeIndex] ?? 0;
    const mask = data[i + 4];
    let canonicalMask = 0;
    for (let bit = 0; bit < modifierMap.length; bit += 1) {
      if (mask & (1 << bit)) {
        const target = modifierMap[bit];
        if (target >= 0) canonicalMask |= 1 << target;
      }
      // Если модификаторов больше 31 — остальные биты игнорируем (как и LSP).
      if (bit >= 30) break;
    }
    out[i + 4] = canonicalMask;
  }
  return out;
}

function normalizeFileUri(uri) {
  if (!uri) return uri;
  try {
    return decodeURI(uri);
  } catch {
    return uri;
  }
}

module.exports = {
  LANGUAGE_CORE_PROTOCOL_VERSION,
  CURRENT_ENGINE_VERSION,
  DEFAULT_ENGINE,
  CUSTOM_NOTIFICATIONS,
  CUSTOM_REQUESTS,
  CAPABILITY_KEYS,
  EMPTY_CAPABILITIES,
  SEMANTIC_TOKEN_TYPES,
  SEMANTIC_TOKEN_MODIFIERS,
  semanticTokenTypes,
  semanticTokenModifiers,
  languageConfigurationSchema,
  treeSitterSchema,
  docsSchema,
  languageSchema,
  grammarSchema,
  snippetSchema,
  serverSchema,
  packSchema,
  editorSettingsSchema,
  workspaceSettingsSchema,
  tasksSettingsSchema,
  specSettingsSchema,
  gitSettingsSchema,
  projectSettingsSchema,
  validateProjectSettings,
  validatePackManifest,
  isEngineCompatible,
  detectLanguage,
  globToRegExp,
  registerLanguageAlias,
  resolveLanguageAlias,
  emptyCapabilities,
  capabilitiesFromFlags,
  mergeCapabilities,
  remapSemanticTokens,
  normalizeFileUri,
};
