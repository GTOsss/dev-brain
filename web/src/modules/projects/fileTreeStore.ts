import { create } from 'zustand';
import { api } from '@/shared/api/client';
import type {
  ProjectDirectoryListing,
  ProjectEntry,
  ProjectGitStatus,
  ProjectGitStatusEntry,
} from '@/shared/types';
import { collectDeletedVirtualPaths } from '@/modules/projects/gitTree';

export const ROOT_PATH = '';

export interface DirectoryState {
  entries: ProjectEntry[];
  loaded: boolean;
  loading: boolean;
  error: string | null;
}

type EntryType = 'directory' | 'file';

interface PersistedExplorer {
  expanded: string[];
  selectedPath: string | null;
  selectedType: EntryType | null;
  openedFilePath: string | null;
}

interface LoadDirectoryOptions {
  force?: boolean;
  silent?: boolean;
}

interface RefreshOptions {
  silent?: boolean;
}

interface ExpandDirectoryOptions {
  skipLoad?: boolean;
}

interface SelectEntryOptions {
  openFile?: boolean;
}

interface FileTreeState {
  projectId: string | null;
  directories: Record<string, DirectoryState>;
  expanded: Record<string, boolean>;
  selectedPath: string | null;
  selectedType: EntryType | null;
  openedFilePath: string | null;
  refreshing: boolean;
  gitEntries: ProjectGitStatusEntry[];
  isGitRepository: boolean;
  gitRefreshing: boolean;

  init: (projectId: string | null) => void;
  loadDirectory: (dirPath: string, options?: LoadDirectoryOptions) => Promise<void>;
  refresh: (options?: RefreshOptions) => Promise<void>;
  refreshGitStatus: () => Promise<void>;
  toggleDirectory: (dirPath: string, options?: ExpandDirectoryOptions) => void;
  expandDirectory: (dirPath: string, options?: ExpandDirectoryOptions) => void;
  collapseDirectory: (dirPath: string) => void;
  collapseAll: () => void;
  selectEntry: (entry: ProjectEntry, options?: SelectEntryOptions) => void;
  openFile: (path: string) => void;
  closeFile: () => void;
  revealPath: (
    relativePath: string,
    options?: { force?: boolean; openFile?: boolean },
  ) => Promise<boolean>;
  createEntry: (
    relativePath: string,
    kind: 'file' | 'directory',
  ) => Promise<string>;
  renameEntry: (
    relativePath: string,
    newPath: string,
    options?: { onRenamed?: (from: string, to: string) => void | Promise<void> },
  ) => Promise<string>;
  deleteEntry: (
    relativePath: string,
    options?: { onDeleted?: (path: string) => void | Promise<void> },
  ) => Promise<void>;
}

function storageKey(projectId: string) {
  return `dev-brain-explorer:${projectId}`;
}

function readPersisted(projectId: string): PersistedExplorer {
  const empty: PersistedExplorer = {
    expanded: [],
    selectedPath: null,
    selectedType: null,
    openedFilePath: null,
  };
  try {
    const raw = localStorage.getItem(storageKey(projectId));
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<PersistedExplorer>;
    return {
      expanded: Array.isArray(parsed.expanded)
        ? parsed.expanded.filter((path): path is string => typeof path === 'string')
        : [],
      selectedPath: typeof parsed.selectedPath === 'string' ? parsed.selectedPath : null,
      selectedType:
        parsed.selectedType === 'directory' || parsed.selectedType === 'file'
          ? parsed.selectedType
          : null,
      openedFilePath:
        typeof parsed.openedFilePath === 'string' ? parsed.openedFilePath : null,
    };
  } catch {
    return empty;
  }
}

function savePersisted(state: FileTreeState) {
  if (!state.projectId) return;
  try {
    const payload: PersistedExplorer = {
      expanded: Object.keys(state.expanded).filter(
        (path) => path !== ROOT_PATH && state.expanded[path],
      ),
      selectedPath: state.selectedPath,
      selectedType: state.selectedType,
      openedFilePath: state.openedFilePath,
    };
    localStorage.setItem(storageKey(state.projectId), JSON.stringify(payload));
  } catch {
    // localStorage может быть недоступен (приватный режим/переполнение)
  }
}

function withDirectory(
  state: FileTreeState,
  dirPath: string,
  patch: Partial<DirectoryState>,
): Partial<FileTreeState> {
  const previous = state.directories[dirPath] ?? {
    entries: [],
    loaded: false,
    loading: false,
    error: null,
  };
  return {
    directories: {
      ...state.directories,
      [dirPath]: { ...previous, ...patch },
    },
  };
}

function parentPath(relativePath: string): string {
  const index = relativePath.lastIndexOf('/');
  return index === -1 ? ROOT_PATH : relativePath.slice(0, index);
}

export const useFileTreeStore = create<FileTreeState>((set, get) => ({
  projectId: null,
  directories: {},
  expanded: {},
  selectedPath: null,
  selectedType: null,
  openedFilePath: null,
  refreshing: false,
  gitEntries: [],
  isGitRepository: false,
  gitRefreshing: false,

  init: (projectId) => {
    if (get().projectId === projectId) {
      if (!projectId) return;
      const root = get().directories[ROOT_PATH];
      if (!root?.loaded && !root?.loading) {
        void get().loadDirectory(ROOT_PATH);
      } else {
        void get().refresh({ silent: true });
      }
      void get().refreshGitStatus();
      return;
    }

    if (!projectId) {
      set({
        projectId: null,
        directories: {},
        expanded: {},
        selectedPath: null,
        selectedType: null,
        openedFilePath: null,
        refreshing: false,
        gitEntries: [],
        isGitRepository: false,
        gitRefreshing: false,
      });
      return;
    }

    const persisted = readPersisted(projectId);
    const expanded: Record<string, boolean> = { [ROOT_PATH]: true };
    for (const path of persisted.expanded) {
      if (path !== ROOT_PATH) expanded[path] = true;
    }

    set({
      projectId,
      directories: {},
      expanded,
      selectedPath: persisted.selectedPath,
      selectedType: persisted.selectedType,
      openedFilePath: persisted.openedFilePath,
      refreshing: false,
      gitEntries: [],
      isGitRepository: false,
      gitRefreshing: false,
    });

    void get().loadDirectory(ROOT_PATH);
    for (const dirPath of Object.keys(expanded)) {
      if (dirPath !== ROOT_PATH) void get().loadDirectory(dirPath);
    }
    void get().refreshGitStatus();
  },

  loadDirectory: async (dirPath, options = {}) => {
    const projectId = get().projectId;
    if (!projectId) return;

    const existing = get().directories[dirPath];
    if (existing?.loading) return;
    if (existing?.loaded && !options.force) return;

    const silent = Boolean(options.silent);
    const hadLoaded = Boolean(existing?.loaded);

    set((state) =>
      withDirectory(state, dirPath, {
        loading: true,
        error: silent && hadLoaded ? (existing?.error ?? null) : null,
      }),
    );

    try {
      const listing = await api<ProjectDirectoryListing>(
        `/projects/${projectId}/files?path=${encodeURIComponent(dirPath)}`,
      );
      if (get().projectId !== projectId) return;
      set((state) =>
        withDirectory(state, dirPath, {
          entries: listing.entries,
          loaded: true,
          loading: false,
          error: null,
        }),
      );
    } catch (error) {
      if (get().projectId !== projectId) return;
      const message =
        error instanceof Error ? error.message : 'Не удалось загрузить директорию';
      if (silent && hadLoaded) {
        set((state) => withDirectory(state, dirPath, { loading: false }));
      } else {
        set((state) =>
          withDirectory(state, dirPath, { loading: false, error: message }),
        );
      }
    }
  },

  refreshGitStatus: async () => {
    const projectId = get().projectId;
    if (!projectId || get().gitRefreshing) return;

    set({ gitRefreshing: true });
    try {
      const status = await api<ProjectGitStatus>(`/projects/${projectId}/git-status`);
      if (get().projectId !== projectId) return;

      const deletedPaths = new Set(
        status.entries
          .filter((entry) => entry.status === 'deleted')
          .map((entry) => entry.path),
      );
      const openedFilePath = get().openedFilePath;
      if (openedFilePath && deletedPaths.has(openedFilePath)) {
        set({
          gitEntries: status.entries,
          isGitRepository: status.isGitRepository,
          openedFilePath: null,
        });
        savePersisted(get());
        return;
      }

      set({
        gitEntries: status.entries,
        isGitRepository: status.isGitRepository,
      });
    } catch {
      // Если git недоступен или команда не выполнилась — оставляем прежние статусы.
    } finally {
      if (get().projectId === projectId) set({ gitRefreshing: false });
    }
  },

  refresh: async (options = {}) => {
    const state = get();
    const projectId = state.projectId;
    if (!projectId || state.refreshing) return;

    const targets = new Set<string>([ROOT_PATH]);
    for (const [dirPath, directory] of Object.entries(state.directories)) {
      if (dirPath === ROOT_PATH || !state.expanded[dirPath]) continue;
      if (directory.loading || directory.loaded) {
        targets.add(dirPath);
      } else if (directory.error && !options.silent) {
        // Ошибочные директории повторяем только при ручном обновлении.
        targets.add(dirPath);
      }
    }

    set({ refreshing: true });
    try {
      await Promise.all([
        ...Array.from(targets).map((dirPath) => {
          const directory = get().directories[dirPath];
          if (directory?.loading) return Promise.resolve();
          return get().loadDirectory(dirPath, {
            force: true,
            silent: options.silent,
          });
        }),
        get().refreshGitStatus(),
      ]);

      if (get().projectId !== projectId) return;

      const nextState = get();
      const virtualPaths = collectDeletedVirtualPaths(nextState.gitEntries);
      const entryExists = (relativePath: string, type: EntryType, allowVirtual: boolean) => {
        if (relativePath === ROOT_PATH) return true;
        if (allowVirtual && virtualPaths.has(relativePath)) return true;
        const parent = parentPath(relativePath);
        const directory = nextState.directories[parent];
        if (!directory?.loaded) return true;
        return directory.entries.some(
          (entry) => entry.path === relativePath && entry.type === type,
        );
      };

      let nextSelectedPath = nextState.selectedPath;
      let nextSelectedType = nextState.selectedType;
      let nextOpenedFilePath = nextState.openedFilePath;
      let changed = false;

      if (nextSelectedPath !== null) {
        const type: EntryType =
          nextSelectedType ?? (nextSelectedPath === ROOT_PATH ? 'directory' : 'file');
        if (!entryExists(nextSelectedPath, type, true)) {
          nextSelectedPath = null;
          nextSelectedType = null;
          changed = true;
        }
      }
      if (nextOpenedFilePath !== null && !entryExists(nextOpenedFilePath, 'file', false)) {
        nextOpenedFilePath = null;
        changed = true;
      }

      if (changed) {
        set({
          selectedPath: nextSelectedPath,
          selectedType: nextSelectedType,
          openedFilePath: nextOpenedFilePath,
        });
        savePersisted(get());
      }
    } finally {
      if (get().projectId === projectId) set({ refreshing: false });
    }
  },

  toggleDirectory: (dirPath, options) => {
    if (get().expanded[dirPath]) {
      get().collapseDirectory(dirPath);
    } else {
      get().expandDirectory(dirPath, options);
    }
  },

  expandDirectory: (dirPath, options) => {
    const state = get();
    if (!state.projectId) return;
    if (state.expanded[dirPath]) {
      if (options?.skipLoad) return;
      const directory = state.directories[dirPath];
      if (!directory?.loaded && !directory?.loading) {
        void get().loadDirectory(dirPath);
      } else if (directory?.loaded) {
        void get().loadDirectory(dirPath, { force: true, silent: true });
      }
      return;
    }

    set({ expanded: { ...state.expanded, [dirPath]: true } });
    savePersisted(get());

    if (options?.skipLoad) return;

    const directory = get().directories[dirPath];
    if (directory?.loaded) {
      void get().loadDirectory(dirPath, { force: true, silent: true });
    } else {
      void get().loadDirectory(dirPath);
    }
  },

  collapseDirectory: (dirPath) => {
    const state = get();
    if (!state.projectId || !state.expanded[dirPath]) return;
    const expanded = { ...state.expanded };
    delete expanded[dirPath];

    const selectedInside =
      state.selectedPath !== null &&
      state.selectedPath !== dirPath &&
      (dirPath === ROOT_PATH
        ? state.selectedPath !== ROOT_PATH
        : state.selectedPath.startsWith(`${dirPath}/`));

    set({
      expanded,
      ...(selectedInside
        ? { selectedPath: dirPath, selectedType: 'directory' as const }
        : {}),
    });
    savePersisted(get());
  },

  collapseAll: () => {
    const state = get();
    if (!state.projectId) return;
    set({
      expanded: { [ROOT_PATH]: true },
      selectedPath: ROOT_PATH,
      selectedType: 'directory',
    });
    savePersisted(get());
  },

  selectEntry: (entry, options) => {
    if (!get().projectId) return;
    if (entry.type === 'file') {
      const shouldOpen = options?.openFile !== false;
      set({
        selectedPath: entry.path,
        selectedType: 'file',
        ...(shouldOpen ? { openedFilePath: entry.path } : {}),
      });
    } else {
      set({ selectedPath: entry.path, selectedType: 'directory' });
    }
    savePersisted(get());
  },

  openFile: (path) => {
    if (!get().projectId) return;
    set({
      selectedPath: path,
      selectedType: 'file',
      openedFilePath: path,
    });
    savePersisted(get());
  },

  closeFile: () => {
    if (!get().projectId || get().openedFilePath === null) return;
    set({ openedFilePath: null });
    savePersisted(get());
  },

  revealPath: async (relativePath, options = {}) => {
    const projectId = get().projectId;
    if (!projectId || !relativePath) return false;
    const segments = relativePath.replace(/\\/g, '/').split('/').filter(Boolean);
    if (segments.length === 0) return false;
    const dirs = [ROOT_PATH];
    for (let index = 1; index < segments.length; index += 1) {
      dirs.push(segments.slice(0, index).join('/'));
    }

    const expanded: Record<string, boolean> = { ...get().expanded, [ROOT_PATH]: true };
    for (const dir of dirs) expanded[dir] = true;
    set({ expanded });
    savePersisted(get());

    await Promise.all(
      dirs.map((dir) => get().loadDirectory(dir, { force: Boolean(options.force) })),
    );
    if (get().projectId !== projectId) return false;

    const parent = segments.length > 1 ? segments.slice(0, -1).join('/') : ROOT_PATH;
    const entry = get().directories[parent]?.entries.find(
      (item) => item.path === relativePath,
    );
    if (!entry) return false;

    set({
      selectedPath: entry.path,
      selectedType: entry.type,
      ...(entry.type === 'file' && options.openFile
        ? { openedFilePath: entry.path }
        : {}),
    });
    savePersisted(get());
    return true;
  },

  createEntry: async (relativePath, kind) => {
    const projectId = get().projectId;
    if (!projectId) throw new Error('Проект не открыт');
    const result = await api<{ ok: boolean; path: string }>(
      `/projects/${projectId}/file-operation`,
      {
        method: 'POST',
        body: JSON.stringify({
          operation: kind === 'directory' ? 'create-directory' : 'create',
          path: relativePath,
        }),
      },
    );
    const createdPath = result.path || relativePath;
    await get().revealPath(createdPath, { force: true });
    void get().refreshGitStatus();
    return createdPath;
  },

  renameEntry: async (relativePath, newPath, options) => {
    const projectId = get().projectId;
    if (!projectId) throw new Error('Проект не открыт');
    const result = await api<{ ok: boolean; path: string; newPath?: string }>(
      `/projects/${projectId}/file-operation`,
      {
        method: 'POST',
        body: JSON.stringify({
          operation: 'rename',
          path: relativePath,
          newPath,
        }),
      },
    );
    const finalPath = result.newPath || newPath;

    await options?.onRenamed?.(relativePath, finalPath);

    const state = get();
    const migratePath = (value: string) => {
      if (value === relativePath) return finalPath;
      if (value.startsWith(`${relativePath}/`)) {
        return finalPath + value.slice(relativePath.length);
      }
      return value;
    };

    const expanded: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(state.expanded)) {
      const nextKey = key === ROOT_PATH ? ROOT_PATH : migratePath(key);
      expanded[nextKey] = value;
    }

    const selectedPath =
      state.selectedPath === null ? null : migratePath(state.selectedPath);
    const openedFilePath =
      state.openedFilePath === null ? null : migratePath(state.openedFilePath);

    set({
      expanded,
      directories: {},
      selectedPath,
      openedFilePath,
      refreshing: false,
    });
    savePersisted(get());

    await Promise.all([
      get().loadDirectory(ROOT_PATH),
      ...Object.keys(expanded)
        .filter((dirPath) => dirPath !== ROOT_PATH)
        .map((dirPath) => get().loadDirectory(dirPath)),
    ]);
    if (get().projectId !== projectId) return finalPath;
    await get().revealPath(finalPath);
    void get().refreshGitStatus();
    return finalPath;
  },

  deleteEntry: async (relativePath, options) => {
    const projectId = get().projectId;
    if (!projectId) throw new Error('Проект не открыт');
    if (!relativePath) throw new Error('Не указан путь для удаления');

    await api<{ ok: boolean; path: string }>(
      `/projects/${projectId}/file-operation`,
      {
        method: 'POST',
        body: JSON.stringify({
          operation: 'delete',
          path: relativePath,
        }),
      },
    );

    await options?.onDeleted?.(relativePath);
    if (get().projectId !== projectId) return;

    const state = get();
    const isAffected = (value: string) =>
      value === relativePath || value.startsWith(`${relativePath}/`);
    const parent = parentPath(relativePath);

    const expanded: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(state.expanded)) {
      if (key === ROOT_PATH || !isAffected(key)) {
        expanded[key] = value;
      }
    }

    const directories: Record<string, DirectoryState> = {};
    for (const [key, directory] of Object.entries(state.directories)) {
      if (isAffected(key)) continue;
      if (key === parent && directory.entries.some((entry) => isAffected(entry.path))) {
        directories[key] = {
          ...directory,
          entries: directory.entries.filter((entry) => !isAffected(entry.path)),
        };
      } else {
        directories[key] = directory;
      }
    }

    const selectedPath =
      state.selectedPath !== null && isAffected(state.selectedPath)
        ? parent
        : state.selectedPath;
    const selectedType =
      state.selectedPath !== null && isAffected(state.selectedPath)
        ? 'directory'
        : state.selectedType;
    const openedFilePath =
      state.openedFilePath !== null && isAffected(state.openedFilePath)
        ? null
        : state.openedFilePath;

    set({
      expanded,
      directories,
      selectedPath,
      selectedType,
      openedFilePath,
    });
    savePersisted(get());

    await get().loadDirectory(parent, { force: true });
    void get().refreshGitStatus();
  },
}));
