import { BadRequestException, Injectable } from '@nestjs/common';
import { promises as fs } from 'fs';
import * as path from 'path';

export interface FolderBrowseEntry {
  name: string;
  path: string;
}

export interface FolderBrowseResult {
  path: string | null;
  parent: string | null;
  roots: string[];
  entries: FolderBrowseEntry[];
}

const MAX_FOLDER_ENTRIES = 2000;

/**
 * Просмотр файловой системы для встроенного в WebUI выбора папки проекта.
 * Работает средствами Node.js, без запуска PowerShell и нативных диалогов,
 * поэтому не зависит от платформы и не вызывает ложных срабатываний антивирусов.
 */
@Injectable()
export class FolderBrowserService {
  async browse(targetPath?: string): Promise<FolderBrowseResult> {
    const input = (targetPath ?? '').trim();
    if (input.includes('\0')) {
      throw new BadRequestException('Некорректный путь');
    }

    const roots = await this.listRoots();

    if (!input) {
      return { path: null, parent: null, roots, entries: [] };
    }

    const absolute = path.resolve(input);

    let stat;
    try {
      stat = await fs.stat(absolute);
    } catch {
      throw new BadRequestException(`Папка не найдена: ${absolute}`);
    }
    if (!stat.isDirectory()) {
      throw new BadRequestException(`Указанный путь не является папкой: ${absolute}`);
    }

    let dirents;
    try {
      dirents = await fs.readdir(absolute, { withFileTypes: true });
    } catch {
      throw new BadRequestException(`Нет доступа к папке: ${absolute}`);
    }

    const entries: FolderBrowseEntry[] = [];
    for (const dirent of dirents) {
      if (!dirent.isDirectory()) continue;
      entries.push({
        name: dirent.name,
        path: path.join(absolute, dirent.name),
      });
    }

    entries.sort((a, b) =>
      a.name.localeCompare(b.name, undefined, {
        numeric: true,
        sensitivity: 'base',
      }),
    );

    const parentCandidate = path.dirname(absolute);
    const parent = parentCandidate === absolute ? null : parentCandidate;

    return {
      path: absolute,
      parent,
      roots,
      entries: entries.slice(0, MAX_FOLDER_ENTRIES),
    };
  }

  private async listRoots(): Promise<string[]> {
    if (process.platform !== 'win32') {
      return ['/'];
    }

    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
    const checks = await Promise.all(
      letters.map(async (letter) => {
        const root = `${letter}:\\`;
        try {
          const stat = await fs.stat(root);
          return stat.isDirectory() ? root : null;
        } catch {
          return null;
        }
      }),
    );
    return checks.filter((root): root is string => root !== null);
  }
}
