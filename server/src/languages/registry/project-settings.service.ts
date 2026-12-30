import { Injectable, Logger } from '@nestjs/common';
import { promises as fs } from 'fs';
import * as path from 'path';
import type { ProjectSettings } from '@dev-brain/language-core';

const SETTINGS_DIR = '.dev-brain';
const SETTINGS_FILE = 'settings.json';

const DEFAULT_SETTINGS: ProjectSettings = {
  files: {
    associations: {},
    watcherExclude: [],
  },
  languages: {
    semanticHighlighting: true,
    inlayHints: true,
    formatOnSave: false,
    codeActionsOnSave: false,
    largeFileThreshold: 2 * 1024 * 1024,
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

function deepMerge<T extends Record<string, unknown>>(base: T, override: Record<string, unknown>): T {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    const previous = result[key];
    if (isPlainObject(previous) && isPlainObject(value)) {
      result[key] = deepMerge(previous, value);
    } else {
      result[key] = value;
    }
  }
  return result as T;
}

/**
 * Настройки проекта в `.dev-brain/settings.json` (в корне проекта).
 * Файл читается с кэшем по mtime; запись атомарная.
 */
@Injectable()
export class ProjectSettingsService {
  private readonly logger = new Logger(ProjectSettingsService.name);
  private readonly cache = new Map<string, { mtimeMs: number; raw: ProjectSettings }>();

  settingsFilePath(projectPath: string) {
    return path.join(projectPath, SETTINGS_DIR, SETTINGS_FILE);
  }

  async readRaw(projectPath: string): Promise<ProjectSettings> {
    const file = this.settingsFilePath(projectPath);
    try {
      const stat = await fs.stat(file);
      const cached = this.cache.get(projectPath);
      if (cached && cached.mtimeMs === stat.mtimeMs) return cached.raw;
      const text = await fs.readFile(file, 'utf8');
      const parsed = text.trim() ? JSON.parse(text) : {};
      const raw = isPlainObject(parsed) ? (parsed as ProjectSettings) : {};
      this.cache.set(projectPath, { mtimeMs: stat.mtimeMs, raw });
      return raw;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        this.logger.warn(`Не удалось прочитать настройки ${file}: ${String(error)}`);
      }
      this.cache.delete(projectPath);
      return {};
    }
  }

  async getEffective(projectPath: string): Promise<ProjectSettings> {
    const raw = await this.readRaw(projectPath);
    return deepMerge(DEFAULT_SETTINGS as Record<string, unknown>, raw as Record<string, unknown>) as ProjectSettings;
  }

  async write(projectPath: string, patch: ProjectSettings): Promise<ProjectSettings> {
    const current = await this.readRaw(projectPath);
    const merged = deepMerge(current as Record<string, unknown>, patch as Record<string, unknown>);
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
