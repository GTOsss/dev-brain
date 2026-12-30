import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import AdmZip from 'adm-zip';
import {
  isEngineCompatible,
  validatePackManifest,
  type LanguagePackManifest,
} from '@dev-brain/language-core';
import { LanguagePackLoader } from './language-pack.loader';
import { LanguageRegistryService } from './language-registry.service';

export interface InstalledPackResult {
  pack: LanguagePackManifest;
  path: string;
  builtin: boolean;
}

function isOutside(parent: string, child: string) {
  const relative = path.relative(parent, child);
  return relative.startsWith('..') || path.isAbsolute(relative);
}

/**
 * Установка/удаление пользовательских языковых паков в DATA_DIR/language-packs/<id>.
 * Принимает директорию или zip; манифест и совместимость engine валидируются.
 */
@Injectable()
export class LanguagePackManagerService {
  private readonly logger = new Logger(LanguagePackManagerService.name);

  constructor(
    private readonly loader: LanguagePackLoader,
    private readonly registry: LanguageRegistryService,
  ) {}

  private async validateDirectory(dir: string): Promise<LanguagePackManifest> {
    const manifestPath = path.join(dir, 'pack.json');
    let raw: unknown;
    try {
      raw = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    } catch (error) {
      throw new BadRequestException(
        `Не удалось прочитать pack.json: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const validation = validatePackManifest(raw);
    if (!validation.ok) {
      throw new BadRequestException(
        `Невалидный манифест пака: ${validation.errors
          .map((issue) => `${issue.path || '<root>'}: ${issue.message}`)
          .join('; ')}`,
      );
    }
    if (!isEngineCompatible(validation.value.engine)) {
      throw new BadRequestException(
        `Пак требует движок ${validation.value.engine}, доступна версия 1.0.0`,
      );
    }
    return validation.value;
  }

  private async findPackRoot(extractedDir: string): Promise<string> {
    if (await this.hasManifest(extractedDir)) return extractedDir;
    const entries = await fs.readdir(extractedDir, { withFileTypes: true });
    const dirs = entries.filter((entry) => entry.isDirectory());
    if (dirs.length === 1) {
      const nested = path.join(extractedDir, dirs[0].name);
      if (await this.hasManifest(nested)) return nested;
    }
    throw new BadRequestException('В архиве не найден pack.json в корне пака');
  }

  private async hasManifest(dir: string) {
    try {
      await fs.access(path.join(dir, 'pack.json'));
      return true;
    } catch {
      return false;
    }
  }

  private async copyPack(sourceDir: string, targetDir: string) {
    await fs.rm(targetDir, { recursive: true, force: true });
    await fs.mkdir(path.dirname(targetDir), { recursive: true });
    await fs.cp(sourceDir, targetDir, {
      recursive: true,
      filter: (src) => {
        const base = path.basename(src);
        if (base === 'node_modules' || base === '.git') return false;
        return true;
      },
    });
  }

  async installFromDirectory(sourcePath: string): Promise<InstalledPackResult> {
    const trimmed = String(sourcePath || '').trim();
    if (!trimmed) throw new BadRequestException('Не указан путь к директории пака');
    const resolved = path.resolve(trimmed);
    let stat;
    try {
      stat = await fs.stat(resolved);
    } catch {
      throw new NotFoundException(`Директория пака не найдена: ${resolved}`);
    }
    if (!stat.isDirectory()) {
      throw new BadRequestException('Указанный путь не является директорией');
    }
    const manifest = await this.validateDirectory(resolved);
    const target = path.join(this.loader.getUserPacksDir(), manifest.id);
    if (path.resolve(resolved) === path.resolve(target)) {
      throw new BadRequestException('Пак уже находится в пользовательской директории паков');
    }
    await this.copyPack(resolved, target);
    await this.loader.reload();
    this.registry.bumpVersion();
    this.logger.log(`Установлен языковой пак ${manifest.id} из ${resolved}`);
    return { pack: manifest, path: target, builtin: false };
  }

  async installFromZip(buffer: Buffer, originalName?: string): Promise<InstalledPackResult> {
    if (!buffer || buffer.length === 0) {
      throw new BadRequestException('Пустой архив языкового пака');
    }
    if (buffer.length > 100 * 1024 * 1024) {
      throw new BadRequestException('Архив языкового пака слишком большой (лимит 100 МБ)');
    }
    let zip: AdmZip;
    try {
      zip = new AdmZip(buffer);
    } catch (error) {
      throw new BadRequestException(
        `Не удалось открыть zip ${originalName ?? ''}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-brain-pack-'));
    try {
      const entries = zip.getEntries();
      for (const entry of entries) {
        const entryName = entry.entryName.replace(/\\/g, '/');
        if (!entryName || entryName.endsWith('/')) continue;
        if (entryName.startsWith('/') || entryName.split('/').includes('..')) {
          throw new BadRequestException(`Недопустимый путь в архиве: ${entryName}`);
        }
        const target = path.resolve(tempRoot, entryName);
        if (isOutside(tempRoot, target)) {
          throw new BadRequestException(`Недопустимый путь в архиве: ${entryName}`);
        }
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, entry.getData());
      }
      const packRoot = await this.findPackRoot(tempRoot);
      return await this.installFromDirectory(packRoot);
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async remove(packId: string): Promise<{ ok: boolean; id: string }> {
    const pack = await this.loader.getPack(packId);
    if (!pack) throw new NotFoundException('Языковой пак не найден');
    if (pack.builtin) {
      throw new BadRequestException('Встроенный языковой пак нельзя удалить — его можно отключить в настройках');
    }
    const target = path.resolve(pack.rootDir);
    const userRoot = path.resolve(this.loader.getUserPacksDir());
    if (isOutside(userRoot, target)) {
      throw new BadRequestException('Директория пака находится вне пользовательской директории паков');
    }
    await fs.rm(target, { recursive: true, force: true });
    await this.loader.reload();
    this.registry.bumpVersion();
    this.logger.log(`Удалён языковой пак ${packId}`);
    return { ok: true, id: packId };
  }
}
