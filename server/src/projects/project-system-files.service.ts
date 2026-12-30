import { BadRequestException, Injectable } from '@nestjs/common';
import { constants, promises as fs } from 'fs';
import * as path from 'path';
import {
  PROJECT_SYSTEM_DIRECTORIES,
  PROJECT_SYSTEM_FILES,
  PROJECT_SYSTEM_ROOT_ENTRIES,
} from './project-system-files.templates';

export type ProjectSystemFilesMode = 'create-missing' | 'overwrite';

export interface ProjectSystemFilesInspection {
  path: string;
  existing: string[];
  missing: string[];
}

export interface ProjectSystemFilesResult {
  action: 'created' | 'confirm' | 'resolved';
  created: string[];
  overwritten: string[];
  existing: string[];
  missing: string[];
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

@Injectable()
export class ProjectSystemFilesService {
  async inspect(projectPath: string): Promise<ProjectSystemFilesInspection> {
    const existing: string[] = [];
    const missing: string[] = [];

    for (const entry of PROJECT_SYSTEM_ROOT_ENTRIES) {
      if (await pathExists(path.join(projectPath, entry))) existing.push(entry);
    }

    for (const dir of PROJECT_SYSTEM_DIRECTORIES) {
      if (!(await pathExists(path.join(projectPath, dir.path)))) missing.push(dir.path);
    }
    for (const file of PROJECT_SYSTEM_FILES) {
      if (!(await pathExists(path.join(projectPath, file.path)))) missing.push(file.path);
    }

    return { path: projectPath, existing, missing };
  }

  /**
   * Готовит системные директории и файлы проекта:
   * - если системных элементов ещё нет — создаёт весь стартовый набор;
   * - если что-то уже есть и режим не выбран — возвращает `confirm` со списком конфликтов;
   * - `create-missing` досоздаёт только отсутствующее, существующее не трогает;
   * - `overwrite` перезаписывает файлы шаблонами (директории сохраняет).
   */
  async prepare(
    projectPath: string,
    mode?: ProjectSystemFilesMode,
  ): Promise<ProjectSystemFilesResult> {
    const inspection = await this.inspect(projectPath);

    if (inspection.existing.length > 0 && !mode) {
      return {
        action: 'confirm',
        created: [],
        overwritten: [],
        existing: inspection.existing,
        missing: inspection.missing,
      };
    }

    if (mode === 'overwrite') {
      const overwritten = await this.overwriteAll(projectPath);
      return {
        action: 'resolved',
        created: [],
        overwritten,
        existing: inspection.existing,
        missing: inspection.missing,
      };
    }

    const created = await this.createMissing(projectPath);
    return {
      action: 'created',
      created,
      overwritten: [],
      existing: inspection.existing,
      missing: inspection.missing,
    };
  }

  private async ensureDirectory(projectPath: string, relativePath: string): Promise<void> {
    const absolute = path.join(projectPath, relativePath);
    try {
      await fs.mkdir(absolute, { recursive: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new BadRequestException(
          `Не удалось создать системную директорию ${relativePath}: путь занят файлом`,
        );
      }
      throw error;
    }
  }

  private async createMissing(projectPath: string): Promise<string[]> {
    const created: string[] = [];

    for (const dir of PROJECT_SYSTEM_DIRECTORIES) {
      await this.ensureDirectory(projectPath, dir.path);
    }

    for (const file of PROJECT_SYSTEM_FILES) {
      const absolute = path.join(projectPath, file.path);
      await fs.mkdir(path.dirname(absolute), { recursive: true });
      try {
        await fs.writeFile(absolute, file.content, { encoding: 'utf8', flag: 'wx' });
        created.push(file.path);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'EEXIST') continue;
        throw error;
      }
    }

    return created;
  }

  private async overwriteAll(projectPath: string): Promise<string[]> {
    const overwritten: string[] = [];

    for (const dir of PROJECT_SYSTEM_DIRECTORIES) {
      await this.ensureDirectory(projectPath, dir.path);
    }

    for (const file of PROJECT_SYSTEM_FILES) {
      const absolute = path.join(projectPath, file.path);
      const existed = await pathExists(absolute);
      if (existed) {
        const stat = await fs.lstat(absolute);
        if (stat.isDirectory()) {
          throw new BadRequestException(
            `Не удалось перезаписать системный файл ${file.path}: путь занят директорией`,
          );
        }
      }
      await fs.mkdir(path.dirname(absolute), { recursive: true });
      await fs.writeFile(absolute, file.content, {
        encoding: 'utf8',
        flag: existed ? constants.O_WRONLY | constants.O_TRUNC | constants.O_CREAT : 'wx',
      });
      if (existed) overwritten.push(file.path);
    }

    return overwritten;
  }
}
