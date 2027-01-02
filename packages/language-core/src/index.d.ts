import type { z } from 'zod';

export const LANGUAGE_CORE_PROTOCOL_VERSION: string;
export const CURRENT_ENGINE_VERSION: string;
export const DEFAULT_ENGINE: string;

export const CUSTOM_NOTIFICATIONS: {
  readonly languageStatus: 'dev-brain/languageStatus';
  readonly registryChanged: 'dev-brain/registryChanged';
  readonly fileChanged: 'dev-brain/fileChanged';
  readonly settingsChanged: 'dev-brain/settingsChanged';
  readonly logMessage: 'dev-brain/logMessage';
};
export const CUSTOM_REQUESTS: {
  readonly refreshRegistry: 'dev-brain/refreshRegistry';
};

export const CAPABILITY_KEYS: readonly string[];
export type LanguageCapabilityKey =
  | 'highlight'
  | 'diagnostics'
  | 'completion'
  | 'hover'
  | 'signatureHelp'
  | 'definition'
  | 'references'
  | 'rename'
  | 'codeActions'
  | 'formatting'
  | 'semanticTokens'
  | 'inlayHints'
  | 'folding'
  | 'symbols'
  | 'workspaceSymbols'
  | 'documentLinks'
  | 'codeLens'
  | 'selectionRange'
  | 'linkedEditing'
  | 'callHierarchy'
  | 'typeHierarchy';

export type LanguageCapabilities = Record<LanguageCapabilityKey, boolean> & Record<string, boolean>;
export const EMPTY_CAPABILITIES: LanguageCapabilities;

export const SEMANTIC_TOKEN_TYPES: readonly string[];
export const SEMANTIC_TOKEN_MODIFIERS: readonly string[];
export const semanticTokenTypes: Record<string, string>;
export const semanticTokenModifiers: Record<string, string>;

export const languageConfigurationSchema: z.ZodTypeAny;
export const treeSitterSchema: z.ZodTypeAny;
export const docsSchema: z.ZodTypeAny;
export const languageSchema: z.ZodTypeAny;
export const grammarSchema: z.ZodTypeAny;
export const snippetSchema: z.ZodTypeAny;
export const serverSchema: z.ZodTypeAny;
export const packSchema: z.ZodTypeAny;
export const editorSettingsSchema: z.ZodTypeAny;
export const workspaceSettingsSchema: z.ZodTypeAny;
export const tasksSettingsSchema: z.ZodTypeAny;
export const specSettingsSchema: z.ZodTypeAny;
export const gitSettingsSchema: z.ZodTypeAny;
export const projectSettingsSchema: z.ZodTypeAny;
export function validateProjectSettings(
  raw: unknown,
): { ok: true; value: ProjectSettings } | { ok: false; errors: Array<{ path: string; message: string }> };

export interface LanguageConfiguration {
  comments?: { lineComment?: string; blockComment?: [string, string] };
  brackets?: [string, string][];
  autoClosingPairs?: unknown[];
  surroundingPairs?: unknown[];
  autoCloseBefore?: string;
  wordPattern?: string;
  indentationRules?: unknown;
  onEnterRules?: unknown[];
  folding?: unknown;
  colorizeBrackets?: boolean;
  [key: string]: unknown;
}

export interface TreeSitterDescriptor {
  grammar: string;
  tags?: string;
  folding?: string;
  highlights?: string;
  language?: string;
}

export interface LanguageManifest {
  id: string;
  aliases?: string[];
  extensions?: string[];
  filenames?: string[];
  filenamePatterns?: string[];
  firstLine?: string;
  mimetypes?: string[];
  configuration?: string;
  grammar?: string;
  snippets?: string[];
  treeSitter?: TreeSitterDescriptor;
  docs?: { directory?: string; include?: string[] };
  comments?: { lineComment?: string; blockComment?: [string, string] };
  embeddedLanguages?: Record<string, string>;
  color?: string;
}

export interface GrammarManifest {
  language?: string;
  scopeName: string;
  path: string;
  embeddedLanguages?: Record<string, string>;
  injectTo?: string[];
  tokenTypes?: Record<string, string>;
}

export interface SnippetManifest {
  language: string;
  path: string;
}

export interface ServerManifest {
  id: string;
  name?: string;
  languages?: string[];
  languageIds?: string[];
  command: string;
  provider?: string;
  capabilities?: string[];
  args?: string[];
  transport?: 'stdio';
  rootMarkers?: string[];
  defaultSettings?: unknown;
  initializationOptions?: unknown;
  required?: boolean;
  bundled?: boolean;
  npm?: string;
  modulePath?: string;
  enabled?: boolean;
  env?: Record<string, string>;
}

export interface LanguagePackManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  engine: string;
  languages: LanguageManifest[];
  grammars?: GrammarManifest[];
  snippets?: SnippetManifest[];
  servers?: ServerManifest[];
  docs?: unknown;
  themes?: unknown;
}

export type PackValidationResult =
  | { ok: true; value: LanguagePackManifest }
  | { ok: false; errors: Array<{ path: string; message: string }> };

export function validatePackManifest(raw: unknown): PackValidationResult;
export function isEngineCompatible(engine: string, currentVersion?: string): boolean;
export function globToRegExp(pattern: string): RegExp;
export function registerLanguageAlias(alias: string, languageId: string): void;
export function resolveLanguageAlias(value: string): string | null;

export interface LanguageServerStatus {
  id: string;
  packId: string;
  name?: string;
  status: 'missing' | 'starting' | 'ready' | 'error' | 'stopped';
  message?: string;
  languageIds: string[];
}

export interface LanguageDto {
  id: string;
  name: string;
  aliases: string[];
  extensions: string[];
  filenames: string[];
  filenamePatterns: string[];
  firstLine?: string;
  mimetypes: string[];
  packId: string;
  enabled: boolean;
  capabilities: LanguageCapabilities;
  grammarScopeName?: string;
  grammars?: GrammarManifest[];
  configurationPath?: string;
  snippets?: Array<{ language: string; path: string }>;
  treeSitter?: TreeSitterDescriptor;
  servers: LanguageServerStatus[];
  comments?: { lineComment?: string; blockComment?: [string, string] };
  embeddedLanguages?: Record<string, string>;
  color?: string;
}

export interface LanguagePackDto {
  id: string;
  name: string;
  version: string;
  description?: string;
  builtin: boolean;
  enabled: boolean;
  engine: string;
  installedAt?: string;
  path?: string;
  languageIds: string[];
}

export interface GrammarRegistryEntry extends GrammarManifest {
  packId: string;
}

export interface SnippetRegistryEntry extends SnippetManifest {
  packId: string;
}

export interface LanguageRegistrySnapshot {
  version: number;
  etag: string;
  packs: LanguagePackDto[];
  languages: LanguageDto[];
  grammars: GrammarRegistryEntry[];
  snippets: SnippetRegistryEntry[];
  settings?: ProjectSettings;
}

export type SpecViewMode = 'all' | 'spec' | 'tasks';

export type AiSessionsViewMode = 'attention' | 'all' | 'archive';
export type MarkdownPreviewMode = 'editor' | 'split' | 'preview';

export interface EditorProjectSettings {
  theme?: 'dev-brain-dark' | 'dev-brain-contrast';
  fontSize?: number;
  lineHeight?: number;
  fontFamily?: string;
  tabSize?: number;
  insertSpaces?: boolean;
  minimap?: boolean;
  wordWrapByLanguage?: Record<string, boolean>;
  bracketPairColorization?: boolean;
  guides?: boolean;
  stickyScroll?: boolean;
  semanticHighlighting?: boolean;
  inlayHints?: boolean;
  formatOnSave?: boolean;
  codeActionsOnSave?: boolean;
  largeFileThreshold?: number;
  markdownPreviewMode?: MarkdownPreviewMode;
  markdownScrollSync?: boolean;
  [key: string]: unknown;
}

export interface WorkspaceProjectSettings {
  autoScroll?: boolean;
  rawTools?: boolean;
  fullWidth?: boolean;
  blockHeightUnlimited?: boolean;
  alwaysOpenActions?: boolean;
  focusZoneHighlight?: boolean;
  sidebarWidths?: {
    explorer?: number;
    ai?: number;
    commit?: number;
    tasks?: number;
    history?: number;
  };
  specPickerWidth?: number;
  tasksSidebarView?: SpecViewMode;
  tasksMainView?: 'tasks' | 'spec';
  specPickerView?: SpecViewMode;
  aiSessionsView?: AiSessionsViewMode;
  [key: string]: unknown;
}

export type TaskType =
  | 'feat'
  | 'fix'
  | 'docs'
  | 'chore'
  | 'refactor'
  | 'perf'
  | 'test'
  | 'style'
  | 'build'
  | 'ci'
  | 'revert';

/** Параметры новой задачи по умолчанию (`tasks.defaults`). */
export interface TaskDefaultsSettings {
  /** Статус новой задачи: `draft` (по умолчанию), `ready` или `done`. */
  status?: 'draft' | 'ready' | 'done';
  /** Целое 1–10. */
  priority?: number;
  worktree?: boolean;
  type?: TaskType;
  /** Scope Conventional Commits: `[a-z0-9._-]`, макс. 40; null/нет — не задан. */
  scope?: string | null;
  /** Шаблон Markdown-тела новой задачи. */
  body?: string;
  [key: string]: unknown;
}

export interface TasksProjectSettings {
  sort?: 'created' | 'updated' | 'priority';
  /** Активные статусы фильтра; пустой массив — все. Старое строковое значение читается для совместимости. */
  statusFilter?: Array<'draft' | 'ready' | 'in-progress' | 'done'>;
  defaults?: TaskDefaultsSettings;
  [key: string]: unknown;
}

export interface SpecProjectSettings {
  viewMode?: MarkdownPreviewMode;
  [key: string]: unknown;
}

export interface GitProjectSettings {
  commitViewMode?: 'tree' | 'flat';
  /** Шаблон сообщения squash-коммита мержа worktree и авто-коммита его изменений. */
  worktreeCommitMessageTemplate?: string;
  [key: string]: unknown;
}

export interface ProjectSettings {
  files?: {
    associations?: Record<string, string>;
    watcherExclude?: string[];
  };
  languages?: {
    /** Устаревшие поля (до появления секции editor); читаются как fallback. */
    semanticHighlighting?: boolean;
    inlayHints?: boolean;
    formatOnSave?: boolean;
    codeActionsOnSave?: boolean;
    largeFileThreshold?: number;
    logLevel?: 'off' | 'error' | 'info' | 'debug' | 'trace';
    prewarmTypeScript?: boolean;
    maxConcurrentServers?: number;
    disabledPacks?: string[];
    enabledPacks?: string[];
    packs?: Record<string, boolean>;
    servers?: Record<string, { enabled?: boolean; path?: string; args?: string[]; settings?: unknown }>;
  };
  json?: {
    schemas?: Array<{ fileMatch?: string[]; url: string; schema?: unknown }>;
    schemaDownload?: { enable?: boolean };
    validate?: boolean;
    format?: boolean;
  };
  markdown?: {
    validateLinks?: boolean;
    suggestPaths?: boolean;
  };
  typescript?: {
    tsdk?: string;
    preferences?: Record<string, unknown>;
    inlayHints?: Record<string, unknown>;
    suggest?: Record<string, unknown>;
    updateImportsOnFileMove?: { enabled?: string };
    format?: { enable?: boolean };
    [key: string]: unknown;
  };
  editor?: EditorProjectSettings;
  workspace?: WorkspaceProjectSettings;
  tasks?: TasksProjectSettings;
  spec?: SpecProjectSettings;
  git?: GitProjectSettings;
  [key: string]: unknown;
}

export function languagesById(registry: Pick<LanguageRegistrySnapshot, 'languages'>): Map<string, LanguageDto>;
export function detectLanguage(
  registry: { languages: LanguageDto[] } | LanguageRegistrySnapshot,
  input: { path: string; firstLine?: string; settings?: ProjectSettings },
): { languageId: string | null; source: 'association' | 'filename' | 'extension' | 'pattern' | 'firstLine' | 'none' };

export function emptyCapabilities(): LanguageCapabilities;
export function capabilitiesFromFlags(flags?: Partial<LanguageCapabilities>): LanguageCapabilities;
export function mergeCapabilities(...items: Array<Partial<LanguageCapabilities> | undefined | null>): LanguageCapabilities;
export function remapSemanticTokens(
  data: number[],
  providerLegend?: { tokenTypes: string[]; tokenModifiers: string[] } | null,
): number[];
export function normalizeFileUri(uri: string): string;
