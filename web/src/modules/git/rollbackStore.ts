import { create } from 'zustand';
import { api } from '@/shared/api/client';
import type { GitRollbackResult } from '@/shared/types';
import { documentService } from '@/modules/editor/documents/documentService';
import { useFileTreeStore } from '@/modules/projects/fileTreeStore';
import { useGitCommitStore } from '@/modules/git/store';
import { useSpecStore } from '@/modules/spec/store';
import { useTasksStore } from '@/modules/tasks/store';
import type { RollbackSource } from './rollbackTargets';

export interface RollbackRequest {
  projectId: string;
  paths: string[];
  source: RollbackSource;
}

export interface RollbackNotice {
  type: 'success' | 'warning' | 'error';
  text: string;
}

interface RequestRollbackInput {
  projectId: string;
  paths: string[];
  source: RollbackSource;
}

interface GitRollbackState {
  /** Открытое подтверждение отката (общая модалка для всех разделов). */
  request: RollbackRequest | null;
  /** Идёт запрос отката: кнопки диалога заблокированы, закрытие игнорируется. */
  busy: boolean;
  /** Ошибка последней попытки — показывается внутри открытого диалога. */
  error: string | null;
  /** Всплывающее уведомление после отката (вне режима коммита). */
  notice: RollbackNotice | null;

  requestRollback: (input: RequestRollbackInput) => boolean;
  cancelRollback: () => void;
  confirmRollback: () => Promise<boolean>;
  showNotice: (type: RollbackNotice['type'], text: string) => void;
  clearNotice: () => void;
}

function rollbackAffectsSpecOrTasks(paths: string[]): boolean {
  return paths.some(
    (path) =>
      path === '.spec' ||
      path.startsWith('.spec/') ||
      path === '.task-manager' ||
      path.startsWith('.task-manager/'),
  );
}

export const useGitRollbackStore = create<GitRollbackState>((set, get) => ({
  request: null,
  busy: false,
  error: null,
  notice: null,

  requestRollback: ({ projectId, paths, source }) => {
    const state = get();
    if (state.busy || state.request) return false;
    if (!projectId) return false;
    const uniquePaths = Array.from(new Set(paths.filter((path) => path.length > 0)));
    if (uniquePaths.length === 0) {
      set({
        notice: { type: 'warning', text: 'Нет локальных изменений для отката' },
      });
      return false;
    }
    set({
      request: { projectId, paths: uniquePaths, source },
      error: null,
      notice: null,
    });
    return true;
  },

  cancelRollback: () => {
    if (get().busy) return;
    set({ request: null, error: null });
  },

  confirmRollback: async () => {
    const request = get().request;
    if (!request || get().busy) return false;
    const { projectId, paths } = request;
    set({ busy: true, error: null });
    useGitCommitStore.getState().setRollbackBusy(projectId, true);
    try {
      await documentService.prepareForRollback(projectId, paths);
      const result = await api<GitRollbackResult>(
        `/projects/${projectId}/git-rollback`,
        {
          method: 'POST',
          body: JSON.stringify({ files: paths }),
        },
      );

      try {
        await documentService.syncAfterRollback(projectId, paths, result.rolledBack);
      } catch {
        // Синхронизация вкладок не должна отменять уже выполненный откат.
      }

      const commitBefore = useGitCommitStore.getState();
      const commitOpenForProject =
        commitBefore.open &&
        commitBefore.projectId === projectId &&
        Boolean(commitBefore.status);
      useGitCommitStore.getState().syncAfterRollback(projectId, result);

      if (useFileTreeStore.getState().projectId === projectId) {
        try {
          await useFileTreeStore.getState().refresh({ silent: true });
        } catch {
          // Обновление дерева не должно превращать выполненный откат в ошибку.
        }
        void useFileTreeStore.getState().refreshGitStatus();
      }

      if (rollbackAffectsSpecOrTasks([...paths, ...result.rolledBack])) {
        if (useSpecStore.getState().projectId === projectId) {
          void useSpecStore
            .getState()
            .refresh()
            .catch(() => undefined);
        }
        if (useTasksStore.getState().projectId === projectId) {
          void useTasksStore
            .getState()
            .refresh()
            .catch(() => undefined);
        }
      }

      const text = `Изменения откачены: ${result.rolledBack.length} файл(ов)`;
      set({
        request: null,
        busy: false,
        error: null,
        notice: commitOpenForProject ? null : { type: 'success', text },
      });
      return true;
    } catch (error) {
      documentService.restoreAutoSaveAfterFailedRollback(projectId, paths);
      useGitCommitStore.getState().setRollbackBusy(projectId, false);
      set({
        busy: false,
        error:
          error instanceof Error ? error.message : 'Не удалось откатить изменения',
      });
      return false;
    }
  },

  showNotice: (type, text) => {
    set({ notice: { type, text } });
  },

  clearNotice: () => {
    set({ notice: null });
  },
}));
