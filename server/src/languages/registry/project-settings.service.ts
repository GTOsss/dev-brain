import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { promises as fs } from 'fs';
import * as path from 'path';
import {
  validateProjectSettings,
  type EditorProjectSettings,
  type ProjectSettings,
} from '@dev-brain/language-core';

const SETTINGS_DIR = '.dev-brain';
const SETTINGS_FILE = 'settings.json';
const LEGACY_SETTINGS_DIR = '.ai-ide';

const LEGACY_EDITOR_KEYS = [
  'semanticHighlighting',
  'inlayHints',
  'formatOnSave',
  'codeActionsOnSave',
  'largeFileThreshold',
] as const;

const DEFAULT_FONT_FAMILY =
  "'JetBrains Mono', 'Cascadia Code', Consolas, 'Courier New', monospace";

const DEFAULT_SETTINGS: ProjectSettings = {
  editor: {
    theme: 'dev-brain-dark',
    fontSize: 13,
    lineHeight: 20,
    fontFamily: DEFAULT_FONT_FAMILY,
    tabSize: 2,
    insertSpaces: true,
    minimap: false,
    wordWrapByLanguage: {},
    bracketPairColorization: true,
    guides: true,
    stickyScroll: true,
    semanticHighlighting: true,
    inlayHints: true,
    formatOnSave: false,
    codeActionsOnSave: false,
    largeFileThreshold: 2 * 1024 * 1024,
    markdownPreviewMode: 'split',
    markdownScrollSync: true,
  },
  workspace: {
    autoScroll: true,
    rawTools: false,
    fullWidth: false,
    blockHeightUnlimited: false,
    alwaysOpenActions: false,
    focusZoneHighlight: true,
    sidebarWidths: { explorer: 288, ai: 288, commit: 288, tasks: 288, history: 288 },
    specPickerWidth: 288,
    tasksSidebarView: 'all',
    tasksMainView: 'tasks',
    specPickerView: 'all',
    aiSessionsView: 'all',
  },
  tasks: {
    sort: 'created',
    statusFilter: [],
    defaults: {
      status: 'draft',
      priority: 5,
      worktree: false,
    },
  },
  spec: {
    viewMode: 'preview',
  },
  git: {
    commitViewMode: 'tree',
    worktreeCommitMessageTemplate: '{{type}}({{scope}}): {{taskTitle|lowerFirst}} ({{taskId}})',
  },
  files: {
    associations: {},
    watcherExclude: [],
  },
  languages: {
    logLevel: 'info',
    prewarmTypeScript: true,
    maxConcurrentServers: 4,
  },
  json: {
    validate: true,
    format: true,
    schemaDownload: { enable: false },
  },
  markdown: {
    validateLinks: true,
    suggestPaths: true,
  },
  typescript: {
    format: { enable: true },
    updateImportsOnFileMove: { enabled: 'always' },
  },
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function deepClone<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => deepClone(item)) as T;
  if (isPlainObject(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = deepClone(item);
    }
    return result as T;
  }
  return value;
}

function deepMerge<T extends Record<string, unknown>>(base: T, override: Record<string, unknown>): T {
  const result: Record<string, unknown> = deepClone(base) as Record<string, unknown>;
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    const previous = result[key];
    if (isPlainObject(previous) && isPlainObject(value)) {
      result[key] = deepMerge(previous, value);
    } else {
      result[key] = deepClone(value);
    }
  }
  return result as T;
}

/**
 * Настройки проекта в `.dev-brain/settings.json` (в корне проекта).
 * Файл читается с кэшем по mtime; запись атомарная. Для старых проектов
 * поддерживается fallback-чтение `.ai-ide/settings.json`; запись всегда идёт
 * в `.dev-brain/settings.json`.
 */
@Injectable()
export class ProjectSettingsService {
  private readonly logger = new Logger(ProjectSettingsService.name);
  private readonly cache = new Map<string, { mtimeMs: number; raw: ProjectSettings }>();

  settingsFilePath(projectPath: string) {
    return path.join(projectPath, SETTINGS_DIR, SETTINGS_FILE);
  }

  private legacySettingsFilePath(projectPath: string) {
    return path.join(projectPath, LEGACY_SETTINGS_DIR, SETTINGS_FILE);
  }

  private parseSettings(file: string, text: string): ProjectSettings {
    const parsed = text.trim() ? JSON.parse(text) : {};
    if (!isPlainObject(parsed)) {
      this.logger.warn(`Настройки ${file} должны быть JSON-объектом — файл проигнорирован`);
      return {};
    }
    const validation = validateProjectSettings(parsed);
    if (!validation.ok) {
      const details = validation.errors
        .map((issue) => (issue.path ? `${issue.path}: ${issue.message}` : issue.message))
        .join('; ');
      this.logger.warn(`Настройки ${file} не прошли валидацию (${details}) — файл проигнорирован`);
      return {};
    }
    return validation.value;
  }

  private async readFileWithCache(projectPath: string, file: string): Promise<ProjectSettings | null> {
    const stat = await fs.stat(file);
    const cached = this.cache.get(projectPath);
    if (cached && cached.mtimeMs === stat.mtimeMs) return cached.raw;
    const text = await fs.readFile(file, 'utf8');
    const raw = this.parseSettings(file, text);
    this.cache.set(projectPath, { mtimeMs: stat.mtimeMs, raw });
    return raw;
  }

  async readRaw(projectPath: string): Promise<ProjectSettings> {
    const file = this.settingsFilePath(projectPath);
    try {
      return (await this.readFileWithCache(projectPath, file)) ?? {};
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        this.logger.warn(`Не удалось прочитать настройки ${file}: ${String(error)}`);
        this.cache.delete(projectPath);
        return {};
      }
    }

    const legacyFile = this.legacySettingsFilePath(projectPath);
    try {
      return (await this.readFileWithCache(projectPath, legacyFile)) ?? {};
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        this.logger.warn(`Не удалось прочитать legacy-настройки ${legacyFile}: ${String(error)}`);
      }
      this.cache.delete(projectPath);
      return {};
    }
  }

  async getEffective(projectPath: string): Promise<ProjectSettings> {
    const raw = await this.readRaw(projectPath);
    const effective = deepMerge(
      DEFAULT_SETTINGS as Record<string, unknown>,
      raw as Record<string, unknown>,
    ) as ProjectSettings;

    // Миграция старых полей редактора из секции languages в editor.
    const legacyLanguages = raw.languages as unknown as Record<string, unknown> | undefined;
    const rawEditor = isPlainObject(raw.editor) ? raw.editor : {};
    if (legacyLanguages && effective.editor) {
      const editor: Record<string, unknown> = { ...(effective.editor as EditorProjectSettings) };
      for (const key of LEGACY_EDITOR_KEYS) {
        if (legacyLanguages[key] !== undefined && rawEditor[key] === undefined) {
          editor[key] = legacyLanguages[key];
        }
      }
      effective.editor = editor as EditorProjectSettings;
    }
    return effective;
  }

  async write(projectPath: string, patch: ProjectSettings): Promise<ProjectSettings> {
    const validation = validateProjectSettings(patch);
    if (!validation.ok) {
      const details = validation.errors
        .map((issue) => (issue.path ? `${issue.path}: ${issue.message}` : issue.message))
        .join('; ');
      throw new BadRequestException(`Некорректные настройки проекта: ${details}`);
    }
    const current = await this.readRaw(projectPath);
    const merged = deepMerge(
      current as Record<string, unknown>,
      validation.value as Record<string, unknown>,
    );
    const file = this.settingsFilePath(projectPath);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(temp, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
    await fs.rename(temp, file);
    this.cache.delete(projectPath);
    return this.getEffective(projectPath);
  }

  async ensureExists(projectPath: string, initial?: ProjectSettings) {
    const file = this.settingsFilePath(projectPath);
    try {
      await fs.access(file);
    } catch {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(
        file,
        `${JSON.stringify(initial ?? { files: { associations: {} } }, null, 2)}\n`,
        'utf8',
      );
    }
  }

  invalidate(projectPath?: string) {
    if (projectPath) this.cache.delete(projectPath);
    else this.cache.clear();
  }
}
