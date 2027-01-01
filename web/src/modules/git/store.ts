import { create } from 'zustand';
import type { GitProjectSettings } from '@dev-brain/language-core';
import { api } from '@/shared/api/client';
import type {
  GitCommitMessageResult,
  GitCommitResult,
  GitRollbackResult,
  GitStageResult,
  ProjectGitCommitStatus,
  ProjectGitFileDiff,
} from '@/shared/types';
import { useFileTreeStore } from '@/modules/projects/fileTreeStore';
import { useGitHistoryStore } from '@/modules/git/historyStore';

export type CommitViewMode = 'tree' | 'flat';

export interface GitCommitNotice {
  type: 'success' | 'warning';
  text: string;
}

export interface StageOutcome {
  ok: boolean;
  staged: string[];
  warning?: string;
  error?: string;
}

const VIEW_MODE_STORAGE_KEY = 'dev-brain-commit-view-mode';

function readViewMode(): CommitViewMode {
  try {
    return localStorage.getItem(VIEW_MODE_STORAGE_KEY) === 'flat' ? 'flat' : 'tree';
  } catch {
    return 'tree';
  }
}

function writeViewMode(mode: CommitViewMode) {
  try {
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    // localStorage может быть недоступен
  }
}

interface LoadStatusOptions {
  silent?: boolean;
}

interface LoadDiffOptions {
  silent?: boolean;
}

interface CommitOptions {
  push?: boolean;
}

interface GitCommitState {
  open: boolean;
  projectId: string | null;
  status: ProjectGitCommitStatus | null;
  statusLoading: boolean;
  statusRefreshing: boolean;
  statusError: string | null;
  checked: Record<string, boolean>;
  activePath: string | null;
  diff: ProjectGitFileDiff | null;
  diffLoading: boolean;
  diffError: string | null;
  message: string;
  amend: boolean;
  amendPreviousMessage: string | null;
  committing: boolean;
  rollingBack: boolean;
  staging: boolean;
  generatingMessage: boolean;
  actionError: string | null;
  notice: GitCommitNotice | null;
  viewMode: CommitViewMode;

  openCommit: (projectId: string) => void;
  closeCommit: () => void;
  ensureProject: (projectId: string) => void;
  loadStatus: (options?: LoadStatusOptions) => Promise<void>;
  loadDiff: (options?: LoadDiffOptions) => Promise<void>;
  selectFile: (path: string) => void;
  toggleChecked: (path: string) => void;
  setCheckedPaths: (paths: string[], checked: boolean) => void;
  setAllChecked: (checked: boolean) => void;
  applyProjectSettings: (settings: GitProjectSettings) => void;
  setViewMode: (mode: CommitViewMode) => void;
  toggleViewMode: () => void;
  setMessage: (message: string) => void;
  setAmend: (amend: boolean) => void;
  generateMessage: () => Promise<void>;
  refresh: () => Promise<void>;
  commit: (options?: CommitOptions) => Promise<boolean>;
  rollback: () => Promise<boolean>;
  stageForProject: (projectId: string, paths: string[]) => Promise<StageOutcome>;
  initRepository: () => Promise<void>;
  clearNotice: () => void;
  clearActionError: () => void;
}

let statusRequestSeq = 0;
let diffRequestSeq = 0;

function draftKey(projectId: string) {
  return `dev-brain-commit-message:${projectId}`;
}

function readDraft(projectId: string): string {
  try {
    return localStorage.getItem(draftKey(projectId)) ?? '';
  } catch {
    return '';
  }
}

function writeDraft(projectId: string | null, message: string) {
  if (!projectId) return;
  try {
    if (message) localStorage.setItem(draftKey(projectId), message);
    else localStorage.removeItem(draftKey(projectId));
  } catch {
    // localStorage может быть недоступен
  }
}

function resetProjectState(projectId: string) {
  statusRequestSeq += 1;
  diffRequestSeq += 1;
  return {
    projectId,
    status: null,
    statusLoading: false,
    statusRefreshing: false,
    statusError: null,
    checked: {} as Record<string, boolean>,
    activePath: null,
    diff: null,
    diffLoading: false,
    diffError: null,
    message: readDraft(projectId),
    amend: false,
    amendPreviousMessage: null,
    committing: false,
    rollingBack: false,
    staging: false,
    generatingMessage: false,
    actionError: null,
    notice: null,
  };
}

function buildCheckedState(
  status: ProjectGitCommitStatus,
  previous: Record<string, boolean>,
): Record<string, boolean> {
  const checked: Record<string, boolean> = {};
  for (const entry of status.entries) {
    checked[entry.path] = Object.prototype.hasOwnProperty.call(previous, entry.path)
      ? previous[entry.path]
      : true;
  }
  return checked;
}

function resolveActivePath(
  status: ProjectGitCommitStatus,
  previous: string | null,
): string | null {
  return previous && status.entries.some((entry) => entry.path === previous)
    ? previous
    : status.entries[0]?.path ?? null;
}

export const useGitCommitStore = create<GitCommitState>((set, get) => ({
  open: false,
  projectId: null,
  status: null,
  statusLoading: false,
  statusRefreshing: false,
  statusError: null,
  checked: {},
  activePath: null,
  diff: null,
  diffLoading: false,
  diffError: null,
  message: '',
  amend: false,
  amendPreviousMessage: null,
  committing: false,
  rollingBack: false,
  staging: false,
  generatingMessage: false,
  actionError: null,
  notice: null,
  viewMode: readViewMode(),

  openCommit: (projectId) => {
    const state = get();
    if (state.projectId !== projectId) {
      set({ ...resetProjectState(projectId), open: true });
    } else {
      set({ open: true, actionError: null });
    }
    void get().loadStatus();
  },

  closeCommit: () => {
    statusRequestSeq += 1;
    diffRequestSeq += 1;
    set({
      open: false,
      statusLoading: false,
      statusRefreshing: false,
      diffLoading: false,
      staging: false,
      generatingMessage: false,
      actionError: null,
      notice: null,
    });
  },

  ensureProject: (projectId) => {
    const state = get();
    if (!state.open || state.projectId === projectId) return;
    set(resetProjectState(projectId));
    void get().loadStatus();
  },

  loadStatus: async (options = {}) => {
    const projectId = get().projectId;
    if (!projectId) return;

    statusRequestSeq += 1;
    diffRequestSeq += 1;
    const requestId = statusRequestSeq;
    const hasStatus = Boolean(get().status);

    if (!options.silent) {
      set({
        statusLoading: !hasStatus,
        statusRefreshing: hasStatus,
        statusError: null,
      });
    } else if (!hasStatus) {
      set({ statusLoading: true, statusError: null });
    } else {
      set({ statusRefreshing: true });
    }

    try {
      const status = await api<ProjectGitCommitStatus>(
        `/projects/${projectId}/git-commit-status`,
      );
      if (requestId !== statusRequestSeq || get().projectId !== projectId) return;

      const checked = buildCheckedState(status, get().checked);
      const activePath = resolveActivePath(status, get().activePath);

      set({
        status,
        checked,
        activePath,
        statusLoading: false,
        statusRefreshing: false,
        statusError: null,
      });

      if (activePath) {
        const samePath = get().diff?.path === activePath;
        await get().loadDiff({ silent: options.silent || samePath });
      } else {
        diffRequestSeq += 1;
        set({ diff: null, diffLoading: false, diffError: null });
      }
    } catch (error) {
      if (requestId !== statusRequestSeq || get().projectId !== projectId) return;
      set({
        statusLoading: false,
        statusRefreshing: false,
        statusError:
          error instanceof Error ? error.message : 'Не удалось получить статус Git',
      });
    }
  },

  loadDiff: async (options = {}) => {
    const { projectId, activePath } = get();
    if (!projectId || !activePath) {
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
    }

    try {
      const diff = await api<ProjectGitFileDiff>(
        `/projects/${projectId}/git-diff?path=${encodeURIComponent(activePath)}`,
      );
      if (
        requestId !== diffRequestSeq ||
        get().projectId !== projectId ||
        get().activePath !== activePath
      ) {
        return;
      }
      set({ diff, diffLoading: false, diffError: null });
    } catch (error) {
      if (
        requestId !== diffRequestSeq ||
        get().projectId !== projectId ||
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
        diffError:
          error instanceof Error ? error.message : 'Не удалось загрузить изменения файла',
      });
    }
  },

  selectFile: (path) => {
    const state = get();
    if (!state.status?.entries.some((entry) => entry.path === path)) return;
    if (state.activePath === path) return;

    const samePathDiff = state.diff?.path === path ? state.diff : null;
    set({
      activePath: path,
      diff: samePathDiff,
      diffLoading: false,
      diffError: null,
    });
    void get().loadDiff();
  },

  toggleChecked: (path) => {
    set((state) => {
      if (!state.status?.entries.some((entry) => entry.path === path)) return state;
      return {
        checked: { ...state.checked, [path]: !state.checked[path] },
        actionError: null,
      };
    });
  },

  setCheckedPaths: (paths, checked) => {
    set((state) => {
      if (!state.status) return state;
      const validPaths = new Set(state.status.entries.map((entry) => entry.path));
      const next: Record<string, boolean> = { ...state.checked };
      let changed = false;
      for (const path of paths) {
        if (!validPaths.has(path)) continue;
        if (Boolean(next[path]) === checked) continue;
        next[path] = checked;
        changed = true;
      }
      return changed ? { checked: next, actionError: null } : state;
    });
  },

  setAllChecked: (checked) => {
    set((state) => {
      if (!state.status) return state;
      const next: Record<string, boolean> = {};
      for (const entry of state.status.entries) next[entry.path] = checked;
      return { checked: next, actionError: null };
    });
  },

  applyProjectSettings: (settings) => {
    if (settings.commitViewMode === 'tree' || settings.commitViewMode === 'flat') {
      set({ viewMode: settings.commitViewMode });
      writeViewMode(settings.commitViewMode);
    }
  },

  setViewMode: (mode) => {
    set({ viewMode: mode });
    writeViewMode(mode);
  },

  toggleViewMode: () => {
    get().setViewMode(get().viewMode === 'tree' ? 'flat' : 'tree');
  },

  setMessage: (message) => {
    set({ message, actionError: null });
    writeDraft(get().projectId, message);
  },

  setAmend: (amend) => {
    const state = get();
    if (state.amend === amend) return;

    if (amend) {
      const last = state.status?.lastCommitMessage ?? '';
      const nextMessage = last || state.message;
      set({
        amend: true,
        amendPreviousMessage: state.message,
        message: nextMessage,
        actionError: null,
      });
      writeDraft(state.projectId, nextMessage);
    } else {
      const restored = state.amendPreviousMessage ?? '';
      set({
        amend: false,
        amendPreviousMessage: null,
        message: restored,
        actionError: null,
      });
      writeDraft(state.projectId, restored);
    }
  },

  generateMessage: async () => {
    const state = get();
    const projectId = state.projectId;
    if (
      !projectId ||
      state.generatingMessage ||
      state.committing ||
      state.rollingBack ||
      state.staging
    ) {
      return;
    }

    const selected = state.status
      ? state.status.entries
          .filter((entry) => state.checked[entry.path])
          .map((entry) => entry.path)
      : [];
    if (selected.length === 0) {
      set({ actionError: 'Выберите файлы для генерации сообщения коммита' });
      return;
    }

    set({ generatingMessage: true, actionError: null, notice: null });
    try {
      const result = await api<GitCommitMessageResult>(
        `/projects/${projectId}/git-commit-message`,
        {
          method: 'POST',
          body: JSON.stringify({ files: selected }),
        },
      );
      if (get().projectId !== projectId) return;
      set({ generatingMessage: false });
      get().setMessage(result.message);
    } catch (error) {
      if (get().projectId !== projectId) return;
      set({
        generatingMessage: false,
        actionError:
          error instanceof Error
            ? error.message
            : 'Не удалось сгенерировать сообщение коммита',
      });
    }
  },

  refresh: async () => {
    set({ actionError: null, notice: null });
    await get().loadStatus();
  },

  commit: async (options = {}) => {
    const state = get();
    const projectId = state.projectId;
    if (
      !projectId ||
      state.committing ||
      state.rollingBack ||
      state.staging ||
      state.generatingMessage
    ) {
      return false;
    }

    const message = state.message.trim();
    const selected = state.status
      ? state.status.entries
          .filter((entry) => state.checked[entry.path])
          .map((entry) => entry.path)
      : [];

    if (!message) {
      set({ actionError: 'Введите сообщение коммита' });
      return false;
    }
    if (selected.length === 0 && !state.amend) {
      set({ actionError: 'Выберите файлы для коммита' });
      return false;
    }

    set({ committing: true, actionError: null, notice: null });
    try {
      const result = await api<GitCommitResult>(`/projects/${projectId}/git-commit`, {
        method: 'POST',
        body: JSON.stringify({
          message,
          files: selected,
          amend: state.amend,
          push: Boolean(options.push),
        }),
      });
      if (get().projectId !== projectId) return false;

      const nextStatus = result.status;
      const checked = buildCheckedState(nextStatus, state.checked);
      const activePath = resolveActivePath(nextStatus, state.activePath);

      const shortHash = result.hash ? result.hash.slice(0, 7) : '';
      const notice: GitCommitNotice = result.pushError
        ? {
            type: 'warning',
            text: `Коммит ${shortHash} создан, но push не выполнен: ${result.pushError}`,
          }
        : {
            type: 'success',
            text: options.push && result.pushed
              ? `Коммит ${shortHash} создан и отправлен: ${result.subject}`
              : `Коммит ${shortHash} создан: ${result.subject}`,
          };

      set({
        status: nextStatus,
        checked,
        activePath,
        committing: false,
        amend: false,
        amendPreviousMessage: null,
        message: '',
        actionError: null,
        notice,
        diff: activePath && activePath === state.activePath ? get().diff : null,
        diffError: null,
      });
      writeDraft(projectId, '');

      if (activePath) {
        await get().loadDiff({ silent: true });
      } else {
        diffRequestSeq += 1;
        set({ diff: null, diffLoading: false, diffError: null });
      }
      void useFileTreeStore.getState().refreshGitStatus();
      useGitHistoryStore.getState().syncAfterCommit(projectId);
      return true;
    } catch (error) {
      if (get().projectId !== projectId) return false;
      set({
        committing: false,
        actionError:
          error instanceof Error ? error.message : 'Не удалось выполнить коммит',
      });
      return false;
    }
  },

  rollback: async () => {
    const state = get();
    const projectId = state.projectId;
    if (
      !projectId ||
      state.committing ||
      state.rollingBack ||
      state.staging ||
      state.generatingMessage ||
      !state.status
    ) {
      return false;
    }

    const selected = state.status.entries
      .filter((entry) => state.checked[entry.path])
      .map((entry) => entry.path);
    if (selected.length === 0) {
      set({ actionError: 'Выберите файлы для отката' });
      return false;
    }

    set({ rollingBack: true, actionError: null, notice: null });
    try {
      const result = await api<GitRollbackResult>(
        `/projects/${projectId}/git-rollback`,
        {
          method: 'POST',
          body: JSON.stringify({ files: selected }),
        },
      );
      if (get().projectId !== projectId) return false;

      const nextStatus = result.status;
      const checked: Record<string, boolean> = {};
      for (const entry of nextStatus.entries) checked[entry.path] = true;
      const activePath =
        state.activePath &&
        nextStatus.entries.some((entry) => entry.path === state.activePath)
          ? state.activePath
          : nextStatus.entries[0]?.path ?? null;

      set({
        status: nextStatus,
        checked,
        activePath,
        rollingBack: false,
        actionError: null,
        diff: null,
        diffError: null,
        notice: {
          type: 'success',
          text: `Изменения откачены: ${result.rolledBack.length} файл(ов)`,
        },
      });

      if (activePath) {
        await get().loadDiff();
      } else {
        diffRequestSeq += 1;
        set({ diff: null, diffLoading: false, diffError: null });
      }
      void useFileTreeStore.getState().refresh({ silent: true });
      return true;
    } catch (error) {
      if (get().projectId !== projectId) return false;
      set({
        rollingBack: false,
        actionError:
          error instanceof Error ? error.message : 'Не удалось откатить изменения',
      });
      return false;
    }
  },

  stageForProject: async (projectId, paths) => {
    const files = Array.from(new Set(paths.filter((item) => item.length > 0)));
    if (!projectId || files.length === 0) {
      return {
        ok: false,
        staged: [],
        warning: 'Нет изменений для добавления в индекс',
      };
    }

    const state = get();
    const affectsCommitPanel = state.open && state.projectId === projectId;
    if (affectsCommitPanel) {
      if (state.staging || state.committing || state.rollingBack || state.generatingMessage) {
        return { ok: false, staged: [] };
      }
      set({ staging: true, actionError: null, notice: null });
    }

    try {
      const result = await api<GitStageResult>(`/projects/${projectId}/git-stage`, {
        method: 'POST',
        body: JSON.stringify({ files }),
      });

      if (affectsCommitPanel && get().open && get().projectId === projectId) {
        const previousChecked = get().checked;
        const checked = buildCheckedState(result.status, previousChecked);
        const activePath = resolveActivePath(result.status, get().activePath);
        set({
          status: result.status,
          checked,
          activePath,
          staging: false,
          statusLoading: false,
          statusRefreshing: false,
          statusError: null,
          actionError: null,
          notice: {
            type: 'success',
            text: `Добавлено в индекс: ${result.staged.length} файл(ов)`,
          },
        });

        if (activePath) {
          const samePath = get().diff?.path === activePath;
          await get().loadDiff({ silent: samePath });
        } else {
          diffRequestSeq += 1;
          set({ diff: null, diffLoading: false, diffError: null });
        }
      } else if (affectsCommitPanel) {
        set({ staging: false });
      }

      const tree = useFileTreeStore.getState();
      if (tree.projectId === projectId) {
        void tree.refreshGitStatus();
      }
      return { ok: true, staged: result.staged };
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Не удалось добавить изменения в индекс';
      if (affectsCommitPanel && get().open && get().projectId === projectId) {
        set({ staging: false, actionError: message });
      } else if (affectsCommitPanel) {
        set({ staging: false });
      }
      return { ok: false, staged: [], error: message };
    }
  },

  initRepository: async () => {
    const projectId = get().projectId;
    if (!projectId) return;

    set({ statusLoading: true, statusError: null, actionError: null });
    try {
      const status = await api<ProjectGitCommitStatus>(
        `/projects/${projectId}/git-init`,
        { method: 'POST' },
      );
      if (get().projectId !== projectId) return;
      set({
        status,
        checked: {},
        activePath: null,
        diff: null,
        diffLoading: false,
        diffError: null,
        statusLoading: false,
      });
      void useFileTreeStore.getState().refreshGitStatus();
    } catch (error) {
      if (get().projectId !== projectId) return;
      set({
        statusLoading: false,
        statusError:
          error instanceof Error ? error.message : 'Не удалось инициализировать Git',
      });
    }
  },

  clearNotice: () => set({ notice: null }),
  clearActionError: () => set({ actionError: null }),
}));
