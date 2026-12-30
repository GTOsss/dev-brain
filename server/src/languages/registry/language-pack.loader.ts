import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { existsSync, promises as fs } from 'fs';
import * as path from 'path';
import {
  isEngineCompatible,
  validatePackManifest,
  type LanguagePackManifest,
} from '@dev-brain/language-core';

export interface LoadedLanguagePack {
  id: string;
  name: string;
  version: string;
  description?: string;
  builtin: boolean;
  enabled: boolean;
  engine: string;
  rootDir: string;
  manifest: LanguagePackManifest;
}

export interface PackAsset {
  buffer: Buffer;
  contentType: string;
  etag: string;
  mtimeMs: number;
  assetPath: string;
}

const CONTENT_TYPES: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.tmLanguage': 'application/json; charset=utf-8',
  '.plist': 'application/xml; charset=utf-8',
  '.scm': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
};

@Injectable()
export class LanguagePackLoader {
  private readonly logger = new Logger(LanguagePackLoader.name);
  private readonly builtinDir: string;
  private readonly userPacksDir: string;
  private packs: LoadedLanguagePack[] = [];
  private loaded = false;

  constructor(private readonly config: ConfigService) {
    this.builtinDir = this.resolveBuiltinDir();
    this.userPacksDir = path.join(this.resolveDataDir(), 'language-packs');
  }

  private resolveBuiltinDir(): string {
    const envDir = this.config.get<string>('LANGUAGE_PACKS_DIR')?.trim();
    if (envDir) {
      const resolved = path.resolve(process.cwd(), envDir);
      if (existsSync(resolved)) return resolved;
    }
    const candidates = [
      path.resolve(process.cwd(), 'language-packs'),
      path.resolve(process.cwd(), '..', 'language-packs'),
      path.resolve(__dirname, '..', '..', '..', '..', '..', 'language-packs'),
    ];
    return candidates.find((dir) => existsSync(dir)) ?? candidates[1];
  }

  private resolveDataDir(): string {
    const configured = this.config.get<string>('DATA_DIR')?.trim();
    if (configured) return path.resolve(process.cwd(), configured);
    const candidates = [
      path.resolve(process.cwd(), '..', 'data'),
      path.resolve(process.cwd(), 'data'),
    ];
    const existing = candidates.find((dir) => existsSync(path.join(dir, 'harness-presets.json')));
    if (existing) return existing;
    const serverDir = path.resolve(process.cwd(), '..');
    if (path.basename(process.cwd()) === 'server' || existsSync(path.join(serverDir, 'server'))) {
      return path.resolve(process.cwd(), '..', 'data');
    }
    return path.resolve(process.cwd(), 'data');
  }

  getBuiltinDir() {
    return this.builtinDir;
  }

  getUserPacksDir() {
    return this.userPacksDir;
  }

  private async scanRoot(rootDir: string, builtin: boolean, target: Map<string, LoadedLanguagePack>) {
    if (!existsSync(rootDir)) return;
    let entries: import('fs').Dirent[];
    try {
      entries = await fs.readdir(rootDir, { withFileTypes: true });
    } catch (error) {
      this.logger.warn(`Не удалось прочитать директорию паков ${rootDir}: ${String(error)}`);
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (builtin && entry.name === 'node_modules') continue;
      const packDir = path.join(rootDir, entry.name);
      const manifestPath = path.join(packDir, 'pack.json');
      if (!existsSync(manifestPath)) continue;
      await this.loadPack(packDir, manifestPath, builtin, target);
    }
  }

  private async loadPack(
    packDir: string,
    manifestPath: string,
    builtin: boolean,
    target: Map<string, LoadedLanguagePack>,
  ) {
    let raw: unknown;
    try {
      raw = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    } catch (error) {
      this.logger.warn(`Пропущен пак ${packDir}: некорректный JSON — ${String(error)}`);
      return;
    }
    const validation = validatePackManifest(raw);
    if (!validation.ok) {
      this.logger.warn(
        `Пропущен пак ${packDir}: ${validation.errors
          .map((issue) => `${issue.path || '<root>'}: ${issue.message}`)
          .join('; ')}`,
      );
      return;
    }
    const manifest = validation.value;
    if (!isEngineCompatible(manifest.engine)) {
      this.logger.warn(
        `Пропущен пак ${manifest.id}: требуется движок ${manifest.engine}, доступен 1.0.0`,
      );
      return;
    }
    // Пользовательский пак имеет приоритет над встроенным с тем же id.
    const existing = target.get(manifest.id);
    if (existing && existing.builtin && !builtin) {
      target.set(manifest.id, {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        description: manifest.description,
        builtin: false,
        enabled: true,
        engine: manifest.engine,
        rootDir: packDir,
        manifest,
      });
      return;
    }
    if (existing && !existing.builtin && builtin) return;

    target.set(manifest.id, {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description,
      builtin,
      enabled: true,
      engine: manifest.engine,
      rootDir: packDir,
      manifest,
    });
  }

  /** Пересканирует встроенные и пользовательские директории паков. */
  async reload(): Promise<LoadedLanguagePack[]> {
    const target = new Map<string, LoadedLanguagePack>();
    await this.scanRoot(this.builtinDir, true, target);
    await this.scanRoot(this.userPacksDir, false, target);
    this.packs = Array.from(target.values()).sort((a, b) => a.id.localeCompare(b.id));
    this.loaded = true;
    return this.packs;
  }

  async getPacks(): Promise<LoadedLanguagePack[]> {
    if (!this.loaded) await this.reload();
    return this.packs;
  }

  async getPack(id: string): Promise<LoadedLanguagePack | null> {
    const packs = await this.getPacks();
    return packs.find((pack) => pack.id === id) ?? null;
  }

  /**
   * Безопасно читает ассет пака. Любые попытки выйти за пределы директории пака
   * отклоняются.
   */
  async readAsset(packId: string, assetPath: string): Promise<PackAsset | null> {
    const pack = await this.getPack(packId);
    if (!pack) return null;
    const normalized = String(assetPath || '').replace(/\\/g, '/');
    if (
      !normalized ||
      normalized.startsWith('/') ||
      normalized.split('/').some((part) => part === '..' || part === '') ||
      path.isAbsolute(assetPath)
    ) {
      return null;
    }
    const root = path.resolve(pack.rootDir);
    const target = path.resolve(root, normalized);
    const relative = path.relative(root, target);
    if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
    try {
      const realRoot = await fs.realpath(root);
      const realTarget = await fs.realpath(target);
      const realRelative = path.relative(realRoot, realTarget);
      if (realRelative.startsWith('..') || path.isAbsolute(realRelative)) return null;
      const stat = await fs.stat(realTarget);
      if (!stat.isFile()) return null;
      const buffer = await fs.readFile(realTarget);
      const ext = path.extname(realTarget).toLowerCase();
      const contentType =
        CONTENT_TYPES[ext] ||
        (ext.startsWith('.tmLanguage') ? 'application/json; charset=utf-8' : 'application/octet-stream');
      const mtimeMs = stat.mtimeMs;
      const etag = `"${pack.id}:${normalized}:${Math.floor(mtimeMs)}:${stat.size}"`;
      return { buffer, contentType, etag, mtimeMs, assetPath: normalized };
    } catch {
      return null;
    }
  }

  resolvePackFile(packId: string, assetPath: string): string | null {
    const pack = this.packs.find((item) => item.id === packId);
    if (!pack) return null;
    const root = path.resolve(pack.rootDir);
    const target = path.resolve(root, assetPath);
    const relative = path.relative(root, target);
    if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
    return target;
  }

  getDataDir() {
    return this.resolveDataDir();
  }
}
