import {
  BadRequestException,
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

const MAX_FILE_SIZE = 1024 * 1024;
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
}
