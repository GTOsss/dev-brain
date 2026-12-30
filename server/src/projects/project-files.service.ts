import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { promises as fs } from 'fs';
import * as path from 'path';
import { ProjectsService } from './projects.service';

export interface ProjectEntry {
  name: string;
  path: string;
  type: 'directory' | 'file';
}

export interface ProjectDirectoryListing {
  path: string;
  entries: ProjectEntry[];
}

export interface ProjectFileContent {
  path: string;
  name: string;
  size: number;
  content: string | null;
  binary: boolean;
  truncated: boolean;
  mtimeMs: number;
}

export interface ProjectSpecFile {
  name: string;
  /** Путь относительно корня проекта: `.spec/<раздел>/<файл>.md`. */
  path: string;
  /** Путь относительно каталога `.spec/`: `<раздел>/<файл>.md`. */
  relativePath: string;
  title: string;
  description: string;
}

export interface ProjectSpecSection {
  name: string;
  path: string;
  files: ProjectSpecFile[];
}

export interface ProjectSpecTree {
  sections: ProjectSpecSection[];
}

const MAX_SPEC_FILE_BYTES = 256 * 1024;
const MAX_SPEC_DESCRIPTION_LENGTH = 240;

function parseSpecMarkdownSummary(content: string): { title: string; description: string } {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  let title = '';
  let index = 0;
  for (; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (line.startsWith('# ')) {
      title = line.slice(2).trim();
      index += 1;
      break;
    }
  }

  const paragraph: string[] = [];
  for (; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) {
      if (paragraph.length > 0) break;
      continue;
    }
    if (
      line.startsWith('#') ||
      line.startsWith('```') ||
      line.startsWith('|') ||
      line.startsWith('---')
    ) {
      break;
    }
    paragraph.push(line);
  }
  const rawDescription = paragraph.join(' ').replace(/\s+/g, ' ').trim();
  const description =
    rawDescription.length > MAX_SPEC_DESCRIPTION_LENGTH
      ? `${rawDescription.slice(0, MAX_SPEC_DESCRIPTION_LENGTH - 1).trimEnd()}…`
      : rawDescription;
  return { title, description };
}

function compareNaturalNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * Чистое отображаемое имя раздела/файла спецификации:
 * без расширения `.md`, ведущей нумерации и дефисов/подчёркиваний.
 */
function formatSpecDisplayName(rawName: string): string {
  return rawName
    .replace(/\.md$/i, '')
    .replace(/^\s*\d+(?:[._-]\d+)*[._\s-]+/, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const MAX_FILE_SIZE = 2 * 1024 * 1024;
const MAX_DIRECTORY_ENTRIES = 5000;
const BINARY_PROBE_BYTES = 8192;

function isOutsideRoot(relative: string): boolean {
  return (
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  );
}

function isBinaryBuffer(buffer: Buffer): boolean {
  const limit = Math.min(buffer.length, BINARY_PROBE_BYTES);
  for (let i = 0; i < limit; i += 1) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

/**
 * Доступ к файловой системе открытого проекта пользователя.
 * Все пути проверяются на выход за пределы корня проекта (включая симлинки).
 */
@Injectable()
export class ProjectFilesService {
  constructor(private readonly projects: ProjectsService) {}

  private async resolveTarget(projectPath: string, relativePath: string) {
    const input = (relativePath ?? '').trim();
    if (input.includes('\0')) {
      throw new BadRequestException('Некорректный путь');
    }

    const rootAbsolute = path.resolve(projectPath);
    let rootReal: string;
    try {
      rootReal = await fs.realpath(rootAbsolute);
    } catch {
      throw new NotFoundException('Директория проекта недоступна');
    }

    const normalizedInput = input.replace(/\\/g, '/');
    if (path.isAbsolute(input) || /^[a-zA-Z]:/.test(normalizedInput)) {
      throw new BadRequestException('Путь должен быть относительным');
    }

    const candidate = path.resolve(rootAbsolute, normalizedInput || '.');
    const candidateRelative = path.relative(rootAbsolute, candidate);
    if (isOutsideRoot(candidateRelative)) {
      throw new BadRequestException('Путь выходит за пределы проекта');
    }

    let targetReal: string;
    try {
      targetReal = await fs.realpath(candidate);
    } catch {
      throw new NotFoundException('Файл или папка не найдены');
    }

    const realRelative = path.relative(rootReal, targetReal);
    if (isOutsideRoot(realRelative)) {
      throw new BadRequestException('Путь выходит за пределы проекта');
    }

    const relative = realRelative.split(path.sep).join('/');
    return { absolute: targetReal, relative };
  }

  async listDirectory(
    ownerId: string,
    projectId: string,
    relativePath: string,
  ): Promise<ProjectDirectoryListing> {
    const project = await this.projects.findOne(ownerId, projectId);
    const target = await this.resolveTarget(project.path, relativePath);

    let stat;
    try {
      stat = await fs.stat(target.absolute);
    } catch {
      throw new NotFoundException('Файл или папка не найдены');
    }
    if (!stat.isDirectory()) {
      throw new BadRequestException('Путь не является директорией');
    }

    let dirents;
    try {
      dirents = await fs.readdir(target.absolute, { withFileTypes: true });
    } catch {
      throw new BadRequestException('Нет доступа к директории');
    }

    const entries: ProjectEntry[] = [];
    for (const dirent of dirents) {
      if (dirent.isSymbolicLink()) continue;
      if (dirent.isDirectory()) {
        entries.push({
          name: dirent.name,
          path: target.relative ? `${target.relative}/${dirent.name}` : dirent.name,
          type: 'directory',
        });
      } else if (dirent.isFile()) {
        entries.push({
          name: dirent.name,
          path: target.relative ? `${target.relative}/${dirent.name}` : dirent.name,
          type: 'file',
        });
      }
    }

    entries.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, {
        numeric: true,
        sensitivity: 'base',
      });
    });

    return {
      path: target.relative,
      entries: entries.slice(0, MAX_DIRECTORY_ENTRIES),
    };
  }

  async readFile(
    ownerId: string,
    projectId: string,
    relativePath: string,
  ): Promise<ProjectFileContent> {
    if (!relativePath?.trim()) {
      throw new BadRequestException('Не указан путь к файлу');
    }

    const project = await this.projects.findOne(ownerId, projectId);
    const target = await this.resolveTarget(project.path, relativePath);

    let stat;
    try {
      stat = await fs.stat(target.absolute);
    } catch {
      throw new NotFoundException('Файл не найден');
    }
    if (stat.isDirectory()) {
      throw new BadRequestException('Путь указывает на директорию, а не на файл');
    }
    if (!stat.isFile()) {
      throw new BadRequestException('Путь не является обычным файлом');
    }

    const bytesToRead = Math.min(stat.size, MAX_FILE_SIZE);
    const buffer = Buffer.alloc(bytesToRead);
    let bytesRead = 0;
    if (bytesToRead > 0) {
      const handle = await fs.open(target.absolute, 'r');
      try {
        const result = await handle.read(buffer, 0, bytesToRead, 0);
        bytesRead = result.bytesRead;
      } finally {
        await handle.close();
      }
    }

    const chunk = buffer.subarray(0, bytesRead);
    const binary = isBinaryBuffer(chunk);
    const content = binary ? null : chunk.toString('utf8');

    return {
      path: target.relative,
      name: path.posix.basename(target.relative) || path.basename(target.absolute),
      size: stat.size,
      content,
      binary,
      truncated: stat.size > MAX_FILE_SIZE,
      mtimeMs: stat.mtimeMs,
    };
  }

  /**
   * Безопасно резолвит путь для записи (файл может ещё не существовать).
   * Ближайший существующий предок и сам файл (если есть) проверяются на выход
   * за пределы корня проекта, включая симлинки.
   */
  private async resolveForWrite(projectPath: string, relativePath: string) {
    const input = (relativePath ?? '').trim();
    if (!input) throw new BadRequestException('Не указан путь к файлу');
    if (input.includes('\0')) throw new BadRequestException('Некорректный путь');
    const normalizedInput = input.replace(/\\/g, '/');
    if (path.isAbsolute(input) || /^[a-zA-Z]:/.test(normalizedInput) || normalizedInput.startsWith('/')) {
      throw new BadRequestException('Путь должен быть относительным');
    }
    const rootAbsolute = path.resolve(projectPath);
    let rootReal: string;
    try {
      rootReal = await fs.realpath(rootAbsolute);
    } catch {
      throw new NotFoundException('Директория проекта недоступна');
    }
    const candidate = path.resolve(rootAbsolute, normalizedInput);
    const relativeFromRoot = path.relative(rootAbsolute, candidate);
    if (isOutsideRoot(relativeFromRoot)) {
      throw new BadRequestException('Путь выходит за пределы проекта');
    }

    // Проверяем реальный путь самого файла, если он существует.
    try {
      const realTarget = await fs.realpath(candidate);
      const realRelative = path.relative(rootReal, realTarget);
      if (isOutsideRoot(realRelative)) {
        throw new BadRequestException('Путь выходит за пределы проекта');
      }
      return { absolute: realTarget, relative: realRelative.split(path.sep).join('/') };
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      // Файла ещё нет — проверяем ближайший существующий предок.
    }

    let ancestor = path.dirname(candidate);
    while (ancestor !== path.dirname(ancestor)) {
      try {
        const realAncestor = await fs.realpath(ancestor);
        const realRelative = path.relative(rootReal, realAncestor);
        if (isOutsideRoot(realRelative)) {
          throw new BadRequestException('Путь выходит за пределы проекта');
        }
        break;
      } catch (error) {
        if (error instanceof BadRequestException) throw error;
        ancestor = path.dirname(ancestor);
      }
    }
    const relative = path.relative(rootAbsolute, candidate).split(path.sep).join('/');
    return { absolute: candidate, relative };
  }

  async listFileIndex(ownerId: string, projectId: string, limit = 10000) {
    const project = await this.projects.findOne(ownerId, projectId);
    const root = await fs.realpath(path.resolve(project.path)).catch(() => path.resolve(project.path));
    const ignored = new Set([
      'node_modules',
      '.git',
      'dist',
      'build',
      'out',
      'coverage',
      '.next',
      '.nuxt',
      '.turbo',
      '.dev-brain',
      '.idea',
      '.spec',
      '.task-manager',
      '.cache',
    ]);
    const files: Array<{ path: string; name: string }> = [];
    const walk = async (dir: string, relativeDir: string) => {
      if (files.length >= limit) return;
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (files.length >= limit) return;
        if (entry.isSymbolicLink()) continue;
        const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (ignored.has(entry.name)) continue;
          await walk(path.join(dir, entry.name), relative);
        } else if (entry.isFile()) {
          files.push({ path: relative, name: entry.name });
        }
      }
    };
    await walk(root, '');
    return { files };
  }

  /**
   * Дерево живой спецификации проекта: разделы — каталоги в `.spec/`,
   * подразделы — `.md`-файлы внутри них (заголовок H1 и первый абзац).
   */
  async listSpecTree(ownerId: string, projectId: string): Promise<ProjectSpecTree> {
    const project = await this.projects.findOne(ownerId, projectId);
    let specTarget: { absolute: string; relative: string };
    try {
      specTarget = await this.resolveTarget(project.path, '.spec');
    } catch (error) {
      if (error instanceof NotFoundException) return { sections: [] };
      throw error;
    }
    const specStat = await fs.stat(specTarget.absolute).catch(() => null);
    if (!specStat?.isDirectory()) return { sections: [] };

    let rootEntries;
    try {
      rootEntries = await fs.readdir(specTarget.absolute, { withFileTypes: true });
    } catch {
      return { sections: [] };
    }

    const sectionDirections = rootEntries
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .sort((a, b) => compareNaturalNames(a.name, b.name));

    const sections: ProjectSpecSection[] = [];
    for (const sectionDir of sectionDirections) {
      const sectionAbsolute = path.join(specTarget.absolute, sectionDir.name);
      let sectionEntries;
      try {
        sectionEntries = await fs.readdir(sectionAbsolute, { withFileTypes: true });
      } catch {
        continue;
      }
      const fileDirections = sectionEntries
        .filter(
          (entry) =>
            entry.isFile() &&
            !entry.isSymbolicLink() &&
            entry.name.toLowerCase().endsWith('.md'),
        )
        .sort((a, b) => compareNaturalNames(a.name, b.name));

      const files: ProjectSpecFile[] = [];
      for (const fileEntry of fileDirections) {
        const relativePath = `${sectionDir.name}/${fileEntry.name}`;
        let content = '';
        try {
          const raw = await fs.readFile(path.join(sectionAbsolute, fileEntry.name));
          content = raw.subarray(0, MAX_SPEC_FILE_BYTES).toString('utf8');
        } catch {
          content = '';
        }
        const summary = parseSpecMarkdownSummary(content);
        files.push({
          name: fileEntry.name,
          path: `${specTarget.relative}/${relativePath}`,
          relativePath,
          title:
            summary.title ||
            formatSpecDisplayName(fileEntry.name) ||
            fileEntry.name.replace(/\.md$/i, ''),
          description: summary.description,
        });
      }
      sections.push({
        name: sectionDir.name,
        path: `${specTarget.relative}/${sectionDir.name}`,
        files,
      });
    }

    return { sections };
  }

  async writeFile(
    ownerId: string,
    projectId: string,
    relativePath: string,
    content: string,
    options: { baseMtimeMs?: number; force?: boolean; create?: boolean } = {},
  ) {
    if (typeof content !== 'string') {
      throw new BadRequestException('Содержимое файла должно быть строкой');
    }
    const project = await this.projects.findOne(ownerId, projectId);
    const target = await this.resolveForWrite(project.path, relativePath);

    let stat: import('fs').Stats | null = null;
    try {
      stat = await fs.stat(target.absolute);
    } catch {
      stat = null;
    }
    if (stat?.isDirectory()) {
      throw new BadRequestException('Путь указывает на директорию, а не на файл');
    }
    if (!stat && options.create !== true) {
      throw new NotFoundException('Файл не найден');
    }
    if (!stat) {
      await fs.mkdir(path.dirname(target.absolute), { recursive: true });
    }
    if (
      stat &&
      !options.force &&
      typeof options.baseMtimeMs === 'number' &&
      Math.abs(stat.mtimeMs - options.baseMtimeMs) > 1
    ) {
      const bytesToRead = Math.min(stat.size, MAX_FILE_SIZE);
      let currentContent: string | null = null;
      if (bytesToRead > 0) {
        const buffer = Buffer.alloc(bytesToRead);
        const handle = await fs.open(target.absolute, 'r');
        try {
          const result = await handle.read(buffer, 0, bytesToRead, 0);
          const chunk = buffer.subarray(0, result.bytesRead);
          currentContent = isBinaryBuffer(chunk) ? null : chunk.toString('utf8');
        } finally {
          await handle.close();
        }
      }
      throw new ConflictException({
        message: 'Файл изменён на диске после открытия',
        code: 'FILE_CONFLICT',
        path: target.relative,
        currentMtimeMs: stat.mtimeMs,
        currentSize: stat.size,
        currentContent,
        truncated: stat.size > MAX_FILE_SIZE,
      });
    }

    await fs.mkdir(path.dirname(target.absolute), { recursive: true });
    const temp = `${target.absolute}.${process.pid}.${Date.now()}.tmp`;
    try {
      await fs.writeFile(temp, content, 'utf8');
      await fs.rename(temp, target.absolute);
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => undefined);
      // Fallback для файловых систем, не поддерживающих atomic rename поверх файла.
      await fs.writeFile(target.absolute, content, 'utf8');
      void error;
    }
    const nextStat = await fs.stat(target.absolute);
    return {
      ok: true,
      path: target.relative,
      name: path.posix.basename(target.relative) || path.basename(target.absolute),
      size: nextStat.size,
      mtimeMs: nextStat.mtimeMs,
    };
  }

  async fileOperation(
    ownerId: string,
    projectId: string,
    operation: 'create' | 'create-directory' | 'rename' | 'delete',
    relativePath: string,
    options: { newPath?: string; content?: string; overwrite?: boolean } = {},
  ) {
    const project = await this.projects.findOne(ownerId, projectId);
    if (operation === 'create-directory') {
      const target = await this.resolveForWrite(project.path, relativePath);
      const existing = await fs
        .stat(target.absolute)
        .catch(() => null);
      if (existing) {
        throw new ConflictException({
          message: existing.isDirectory()
            ? 'Папка уже существует'
            : 'Файл с таким именем уже существует',
          code: 'FILE_EXISTS',
        });
      }
      try {
        // Рекурсивно создаёт все промежуточные папки (как в WebStorm при вводе пути через /).
        await fs.mkdir(target.absolute, { recursive: true });
      } catch (error) {
        throw new BadRequestException(
          `Не удалось создать папку: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return { ok: true, operation, path: target.relative };
    }
    if (operation === 'create') {
      const target = await this.resolveForWrite(project.path, relativePath);
      const existing = await fs
        .stat(target.absolute)
        .catch(() => null);
      if (existing && !options.overwrite) {
        throw new ConflictException({
          message: existing.isDirectory()
            ? 'Папка с таким именем уже существует'
            : 'Файл уже существует',
          code: 'FILE_EXISTS',
        });
      }
      try {
        // Если в пути есть слэши, недостающие папки создаются рекурсивно (как в WebStorm).
        await fs.mkdir(path.dirname(target.absolute), { recursive: true });
        await fs.writeFile(target.absolute, options.content ?? '', 'utf8');
      } catch (error) {
        throw new BadRequestException(
          `Не удалось создать файл: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return { ok: true, operation, path: target.relative };
    }
    if (operation === 'rename') {
      if (!options.newPath) throw new BadRequestException('Не указан новый путь');
      const from = await this.resolveTarget(project.path, relativePath);
      const to = await this.resolveForWrite(project.path, options.newPath);
      const toExists = await fs
        .stat(to.absolute)
        .then(() => true)
        .catch(() => false);
      if (toExists && !options.overwrite) {
        throw new ConflictException({ message: 'Целевой файл уже существует', code: 'FILE_EXISTS' });
      }
      await fs.mkdir(path.dirname(to.absolute), { recursive: true });
      await fs.rename(from.absolute, to.absolute);
      return { ok: true, operation, path: from.relative, newPath: to.relative };
    }
    if (operation === 'delete') {
      if (!relativePath?.trim()) throw new BadRequestException('Не указан путь для удаления');
      const target = await this.resolveTarget(project.path, relativePath);
      const stat = await fs.lstat(target.absolute);
      if (stat.isDirectory()) {
        await fs.rm(target.absolute, { recursive: true, force: false });
      } else {
        await fs.unlink(target.absolute);
      }
      return { ok: true, operation, path: target.relative };
    }
    throw new BadRequestException('Неизвестная файловая операция');
  }
}
