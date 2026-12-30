import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import chokidar, { type FSWatcher } from 'chokidar';
import { promises as fs } from 'fs';
import * as path from 'path';
import { URI } from 'vscode-uri';

export interface WatchedFileEvent {
  uri: string;
  relativePath: string;
  /** LSP FileChangeType: 1 Created, 2 Changed, 3 Deleted */
  type: 1 | 2 | 3;
}

type ChangeListener = (events: WatchedFileEvent[]) => void;

const DEFAULT_IGNORED_DIRS = [
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.dev-brain',
  '.idea',
  '.spec',
  '.task-manager',
  '.vscode',
  'target',
  'vendor',
];

interface WatcherEntry {
  projectId: string;
  projectPath: string;
  watcher: FSWatcher;
  listeners: Set<ChangeListener>;
  pending: Map<string, { type: 1 | 2 | 3 }>;
  flushTimer: NodeJS.Timeout | null;
  refCount: number;
  includePatterns: Set<string>;
}

/**
 * Следит за файлами открытых проектов через chokidar, батчит события
 * и раздаёт их подписчикам (LSP-шлюз → провайдеры, клиент → внешние изменения).
 */
@Injectable()
export class WorkspaceFilesService implements OnModuleDestroy {
  private readonly logger = new Logger(WorkspaceFilesService.name);
  private readonly watchers = new Map<string, WatcherEntry>();
  private readonly manualIgnore = new Set<string>();

  private isIgnored(relativePath: string) {
    // Единственный файл из системной директории .dev-brain, который нужно наблюдать, —
    // это настройки проекта: изменения должны доходить до шлюза и открытых клиентов.
    if (relativePath === '.dev-brain' || relativePath === '.dev-brain/settings.json') return false;
    const parts = relativePath.split('/');
    if (parts.some((part) => DEFAULT_IGNORED_DIRS.includes(part))) return true;
    for (const pattern of this.manualIgnore) {
      if (relativePath === pattern || relativePath.startsWith(`${pattern}/`)) return true;
    }
    return false;
  }

  private createEntry(projectId: string, projectPath: string): WatcherEntry {
    const normalizedRoot = path.resolve(projectPath);
    const pending = new Map<string, { type: 1 | 2 | 3 }>();
    const entry: WatcherEntry = {
      projectId,
      projectPath: normalizedRoot,
      listeners: new Set(),
      pending,
      flushTimer: null,
      refCount: 0,
      includePatterns: new Set(),
      watcher: null as unknown as FSWatcher,
    };

    const scheduleFlush = () => {
      if (entry.flushTimer) return;
      entry.flushTimer = setTimeout(() => {
        entry.flushTimer = null;
        if (pending.size === 0) return;
        const events: WatchedFileEvent[] = [];
        for (const [relative, value] of pending) {
          events.push({
            uri: URI.file(path.join(normalizedRoot, relative)).toString(),
            relativePath: relative,
            type: value.type,
          });
        }
        pending.clear();
        this.flush(entry, events);
      }, 120);
    };

    const queue = (absolutePath: string, type: 1 | 2 | 3) => {
      const relative = path.relative(normalizedRoot, absolutePath).split(path.sep).join('/');
      if (!relative || relative.startsWith('..') || this.isIgnored(relative)) return;
      const existing = pending.get(relative);
      if (existing) {
        // Created + Changed = Created; Deleted ?????? ?????????
        const mergedType: 1 | 2 | 3 = type === 3 || existing.type === 3 ? 3 : existing.type;
        existing.type = mergedType;
      } else {
        pending.set(relative, { type });
      }
      scheduleFlush();
    };

    const watcher = chokidar.watch(normalizedRoot, {
      ignoreInitial: true,
      persistent: true,
      followSymlinks: false,
      depth: 12,
      awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 40 },
      ignored: (candidatePath: string) => {
        const relative = path.relative(normalizedRoot, candidatePath).split(path.sep).join('/');
        if (!relative) return false;
        return this.isIgnored(relative);
      },
    });

    watcher.on('add', (filePath: string) => queue(filePath, 1));
    watcher.on('change', (filePath: string) => queue(filePath, 2));
    watcher.on('unlink', (filePath: string) => queue(filePath, 3));
    watcher.on('error', (error: unknown) => {
      this.logger.warn(`Watcher ${normalizedRoot}: ${String(error)}`);
    });

    entry.watcher = watcher;
    return entry;
  }

  private flush(entry: WatcherEntry, events: WatchedFileEvent[]) {
    if (events.length === 0) return;
    for (const listener of entry.listeners) {
      try {
        listener(events);
      } catch (error) {
        this.logger.warn(`Ошибка обработчика файловых событий: ${String(error)}`);
      }
    }
  }

  /**
   * Подписка на изменения проекта. Возвращает функцию отписки.
   * Watcher создаётся при первой подписке и закрывается после последней.
   */
  subscribe(projectId: string, projectPath: string, listener: ChangeListener): () => void {
    let entry = this.watchers.get(projectId);
    if (!entry || path.resolve(entry.projectPath) !== path.resolve(projectPath)) {
      if (entry) void entry.watcher.close();
      entry = this.createEntry(projectId, projectPath);
      this.watchers.set(projectId, entry);
      this.logger.log(`Watcher запущен для проекта ${projectId}: ${projectPath}`);
    }
    entry.refCount += 1;
    entry.listeners.add(listener);
    return () => {
      const current = this.watchers.get(projectId);
      if (!current) return;
      current.listeners.delete(listener);
      current.refCount = Math.max(0, current.refCount - 1);
      if (current.refCount === 0) {
        if (current.flushTimer) clearTimeout(current.flushTimer);
        current.flushTimer = null;
        current.pending.clear();
        void current.watcher.close();
        this.watchers.delete(projectId);
      }
    };
  }

  isWatching(projectId: string) {
    return this.watchers.has(projectId);
  }

  async onModuleDestroy() {
    for (const entry of this.watchers.values()) {
      if (entry.flushTimer) clearTimeout(entry.flushTimer);
      await entry.watcher.close();
    }
    this.watchers.clear();
  }

  /** Ручной триггер (используется после серверных файловых операций и в тестах). */
  emitManual(projectId: string, absolutePath: string, type: 1 | 2 | 3) {
    const entry = this.watchers.get(projectId);
    if (!entry) return;
    const relative = path.relative(entry.projectPath, absolutePath).split(path.sep).join('/');
    if (!relative || relative.startsWith('..') || this.isIgnored(relative)) return;
    this.flush(entry, [
      {
        uri: URI.file(path.resolve(absolutePath)).toString(),
        relativePath: relative,
        type,
      },
    ]);
  }

  /** Список файлов проекта (для docs-индекса и markdown-воркспейса). */
  async listFiles(projectPath: string, extensions: string[], limit = 2000): Promise<string[]> {
    const result: string[] = [];
    const root = path.resolve(projectPath);
    const walk = async (dir: string) => {
      if (result.length >= limit) return;
      let entries: import('fs').Dirent[];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const dirent of entries) {
        if (result.length >= limit) return;
        if (dirent.isDirectory()) {
          if (DEFAULT_IGNORED_DIRS.includes(dirent.name)) continue;
          await walk(path.join(dir, dirent.name));
        } else if (dirent.isFile()) {
          if (extensions.some((ext) => dirent.name.toLowerCase().endsWith(ext.toLowerCase()))) {
            result.push(path.join(dir, dirent.name));
          }
        }
      }
    };
    await walk(root);
    return result;
  }
}
