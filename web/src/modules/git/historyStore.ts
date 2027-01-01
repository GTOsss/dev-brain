import { create } from 'zustand';
import { api } from '@/shared/api/client';
import type {
  ProjectGitCommitFileEntry,
  ProjectGitCommitFiles,
  ProjectGitFileDiff,
  ProjectGitHistory,
} from '@/shared/types';

export const GIT_HISTORY_PAGE_SIZE = 50;

interface LoadHistoryOptions {
  silent?: boolean;
  reloadCommit?: boolean;
}

interface LoadCommitFilesOptions {
  preserveActivePath?: boolean;
}

interface LoadDiffOptions {
  silent?: boolean;
}

interface GitHistoryState {
  open: boolean;
  projectId: string | null;
  history: ProjectGitHistory | null;
  loading: boolean;
  refreshing: boolean;
  loadingMore: boolean;
  error: string | null;
  selectedHash: string | null;
  files: ProjectGitCommitFileEntry[];
  filesForHash: string | null;
  filesLoading: boolean;
  filesError: string | null;
  activePath: string | null;
  diff: ProjectGitFileDiff | null;
  diffLoading: boolean;
  diffError: string | null;

  openHistory: (projectId: string) => void;
  closeHistory: () => void;
  ensureProject: (projectId: string | null) => void;
  loadHistory: (options?: LoadHistoryOptions) => Promise<void>;
  loadMore: () => Promise<void>;
  selectCommit: (hash: string) => void;
  loadCommitFiles: (options?: LoadCommitFilesOptions) => Promise<void>;
  selectFile: (path: string) => void;
  loadDiff: (options?: LoadDiffOptions) => Promise<void>;
  refresh: () => Promise<void>;
  syncAfterCommit: (projectId: string) => void;
  clearError: () => void;
}

let historyRequestSeq = 0;
let filesRequestSeq = 0;
let diffRequestSeq = 0;

function resetProjectState(projectId: string) {
  historyRequestSeq += 1;
  filesRequestSeq += 1;
  diffRequestSeq += 1;
  return {
    projectId,
    history: null,
    loading: false,
    refreshing: false,
    loadingMore: false,
    error: null,
    selectedHash: null,
    files: [] as ProjectGitCommitFileEntry[],
    filesForHash: null,
    filesLoading: false,
    filesError: null,
    activePath: null,
    diff: null,
    diffLoading: false,
    diffError: null,
  };
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export const useGitHistoryStore = create<GitHistoryState>((set, get) => ({
  open: false,
  projectId: null,
  history: null,
  loading: false,
  refreshing: false,
  loadingMore: false,
  error: null,
  selectedHash: null,
  files: [],
  filesForHash: null,
  filesLoading: false,
  filesError: null,
  activePath: null,
  diff: null,
  diffLoading: false,
  diffError: null,

  openHistory: (projectId) => {
    const state = get();
    if (state.projectId !== projectId) {
      set({ ...resetProjectState(projectId), open: true });
    } else {
      set({ open: true });
    }
    void get().loadHistory();
  },

  closeHistory: () => {
    historyRequestSeq += 1;
    filesRequestSeq += 1;
    diffRequestSeq += 1;
    set({
      open: false,
      loading: false,
      refreshing: false,
      loadingMore: false,
      filesLoading: false,
      diffLoading: false,
      error: null,
      filesError: null,
      diffError: null,
    });
  },

  ensureProject: (projectId) => {
    const state = get();
    if (!state.open || !projectId || state.projectId === projectId) return;
    set(resetProjectState(projectId));
    void get().loadHistory();
  },

  loadHistory: async (options = {}) => {
    const projectId = get().projectId;
    if (!projectId) return;

    const requestId = ++historyRequestSeq;
    const existing = get().history;
    if (!existing) {
      set({ loading: true, refreshing: false, error: null });
    } else {
      set({ refreshing: true, error: null });
    }

    try {
      const history = await api<ProjectGitHistory>(
        `/projects/${projectId}/git-history?limit=${GIT_HISTORY_PAGE_SIZE}&skip=0`,
      );
      if (requestId !== historyRequestSeq || get().projectId !== projectId) return;

      const previousSelected = get().selectedHash;
      const selectedHash =
        previousSelected && history.commits.some((commit) => commit.hash === previousSelected)
          ? previousSelected
          : history.commits[0]?.hash ?? null;
      const selectionChanged = selectedHash !== previousSelected;

      set({
        history,
        selectedHash,
        loading: false,
        refreshing: false,
        loadingMore: false,
        error: null,
      });

      if (!selectedHash) {
        filesRequestSeq += 1;
        diffRequestSeq += 1;
        set({
          files: [],
          filesForHash: null,
          filesLoading: false,
          filesError: null,
          activePath: null,
          diff: null,
          diffLoading: false,
          diffError: null,
        });
      } else if (selectionChanged || get().filesForHash !== selectedHash) {
        void get().loadCommitFiles();
      } else if (options.reloadCommit) {
        void get().loadCommitFiles({ preserveActivePath: true });
      }
    } catch (error) {
      if (requestId !== historyRequestSeq || get().projectId !== projectId) return;
      set({
        loading: false,
        refreshing: false,
        loadingMore: false,
        error: errorMessage(error, 'Не удалось загрузить историю Git'),
      });
    }
  },

  loadMore: async () => {
    const { projectId, history, loadingMore } = get();
    if (!projectId || !history || !history.hasMore || loadingMore) return;

    const requestId = ++historyRequestSeq;
    const skip = history.commits.length;
    set({ loadingMore: true, error: null });
    try {
      const next = await api<ProjectGitHistory>(
        `/projects/${projectId}/git-history?limit=${GIT_HISTORY_PAGE_SIZE}&skip=${skip}`,
      );
      if (requestId !== historyRequestSeq || get().projectId !== projectId) return;
      const current = get().history;
      if (!current) {
        set({ loadingMore: false });
        return;
      }
      const known = new Set(current.commits.map((commit) => commit.hash));
      const merged = [
        ...current.commits,
        ...next.commits.filter((commit) => !known.has(commit.hash)),
      ];
      set({
        history: { ...current, ...next, commits: merged, skip: 0 },
        loadingMore: false,
        error: null,
      });
    } catch (error) {
      if (requestId !== historyRequestSeq || get().projectId !== projectId) return;
      set({
        loadingMore: false,
        error: errorMessage(error, 'Не удалось загрузить следующие коммиты'),
      });
    }
  },

  selectCommit: (hash) => {
    const state = get();
    if (!state.history?.commits.some((commit) => commit.hash === hash)) return;
    if (state.selectedHash === hash) return;

    filesRequestSeq += 1;
    diffRequestSeq += 1;
    set({
      selectedHash: hash,
      files: [],
      filesForHash: hash,
      filesLoading: true,
      filesError: null,
      activePath: null,
      diff: null,
      diffLoading: false,
      diffError: null,
    });
    void get().loadCommitFiles();
  },

  loadCommitFiles: async (options = {}) => {
    const { projectId, selectedHash } = get();
    if (!projectId || !selectedHash) {
      filesRequestSeq += 1;
      diffRequestSeq += 1;
      set({
        files: [],
        filesForHash: null,
        filesLoading: false,
        filesError: null,
        activePath: null,
        diff: null,
        diffLoading: false,
        diffError: null,
      });
      return;
    }

    const requestId = ++filesRequestSeq;
    const preserve = Boolean(options.preserveActivePath);
    const previousActive = get().activePath;
    const previousDiff = get().diff;

    if (!preserve) {
      diffRequestSeq += 1;
      set({
        files: [],
        filesLoading: true,
        filesError: null,
        filesForHash: selectedHash,
        activePath: null,
        diff: null,
        diffLoading: false,
        diffError: null,
      });
    } else {
      set({ filesLoading: true, filesError: null, filesForHash: selectedHash });
    }

    try {
      const result = await api<ProjectGitCommitFiles>(
        `/projects/${projectId}/git-commit-files?hash=${encodeURIComponent(selectedHash)}`,
      );
      if (
        requestId !== filesRequestSeq ||
        get().projectId !== projectId ||
        get().selectedHash !== selectedHash
      ) {
        return;
      }

      const files = result.files;
      const keepActive = Boolean(
        preserve && previousActive && files.some((file) => file.path === previousActive),
      );
      const activePath = keepActive ? previousActive : files[0]?.path ?? null;
      const keepDiff = Boolean(keepActive && previousDiff?.path === activePath);
      if (!keepActive) diffRequestSeq += 1;

      set({
        files,
        filesLoading: false,
        filesError: null,
        filesForHash: selectedHash,
        activePath,
        diff: keepActive ? previousDiff ?? null : null,
        diffLoading: Boolean(activePath),
        diffError: null,
      });

      if (activePath) {
        await get().loadDiff({ silent: keepDiff });
      } else {
        diffRequestSeq += 1;
        set({ diff: null, diffLoading: false, diffError: null });
      }
    } catch (error) {
      if (
        requestId !== filesRequestSeq ||
        get().projectId !== projectId ||
        get().selectedHash !== selectedHash
      ) {
        return;
      }
      set({
        files: [],
        filesLoading: false,
        filesError: errorMessage(error, 'Не удалось загрузить файлы коммита'),
        activePath: null,
        diff: null,
        diffLoading: false,
        diffError: null,
      });
    }
  },

  selectFile: (path) => {
    const state = get();
    if (!state.files.some((file) => file.path === path)) return;
    if (state.activePath === path) return;

    const samePath = state.diff?.path === path ? state.diff : null;
    diffRequestSeq += 1;
    set({
      activePath: path,
      diff: samePath,
      diffLoading: true,
      diffError: null,
    });
    void get().loadDiff();
  },

  loadDiff: async (options = {}) => {
    const { projectId, selectedHash, activePath } = get();
    if (!projectId || !selectedHash || !activePath) {
      diffRequestSeq += 1;
      set({ diff: null, diffLoading: false, diffError: null });
      return;
    }

    const requestId = ++diffRequestSeq;
    const existing = get().diff;
    const samePath = existing?.path === activePath;
    if (!(options.silent && samePath)) {
      set({
        diffLoading: true,
        diffError: null,
        ...(samePath ? {} : { diff: null }),
      });
    } else {
      set({ diffError: null });
    }

    try {
      const diff = await api<ProjectGitFileDiff>(
        `/projects/${projectId}/git-commit-diff?hash=${encodeURIComponent(
          selectedHash,
        )}&path=${encodeURIComponent(activePath)}`,
      );
      if (
        requestId !== diffRequestSeq ||
        get().projectId !== projectId ||
        get().selectedHash !== selectedHash ||
        get().activePath !== activePath
      ) {
        return;
      }
      set({ diff, diffLoading: false, diffError: null });
    } catch (error) {
      if (
        requestId !== diffRequestSeq ||
        get().projectId !== projectId ||
        get().selectedHash !== selectedHash ||
        get().activePath !== activePath
      ) {
        return;
      }
      if (options.silent && samePath) {
        set({ diffLoading: false });
        return;
      }
      set({
        diff: null,
        diffLoading: false,
        diffError: errorMessage(error, 'Не удалось загрузить изменения файла коммита'),
      });
    }
  },

  refresh: async () => {
    set({ error: null });
    await get().loadHistory({
      silent: Boolean(get().history),
      reloadCommit: true,
    });
  },

  syncAfterCommit: (projectId) => {
    const state = get();
    if (!state.open || state.projectId !== projectId) return;
    void state.loadHistory({ silent: true, reloadCommit: true });
  },

  clearError: () => set({ error: null }),
}));
