import { create } from 'zustand';
import { ApiError } from '@/shared/api/client';
import { getOpenCodeAuthStatus } from './api';
import type { OpenCodeAuthStatus } from './types';

interface OpenCodeAuthState {
  status: OpenCodeAuthStatus | null;
  loading: boolean;
  loaded: boolean;
  error: string | null;
  dialogOpen: boolean;
  refreshStatus: () => Promise<void>;
  setStatus: (status: OpenCodeAuthStatus) => void;
  openDialog: () => void;
  closeDialog: () => void;
  reset: () => void;
}

let statusRequestSeq = 0;

export const useOpenCodeAuthStore = create<OpenCodeAuthState>((set) => ({
  status: null,
  loading: false,
  loaded: false,
  error: null,
  dialogOpen: false,

  refreshStatus: async () => {
    const seq = ++statusRequestSeq;
    set({ loading: true, error: null });
    try {
      const status = await getOpenCodeAuthStatus();
      if (seq !== statusRequestSeq) return;
      set({ status, loading: false, loaded: true, error: null });
    } catch (error) {
      if (seq !== statusRequestSeq) return;
      const message =
        error instanceof ApiError
          ? error.message
          : 'Не удалось проверить авторизацию OpenCode';
      set({ loading: false, loaded: true, error: message });
    }
  },

  setStatus: (status) => {
    statusRequestSeq += 1;
    set({ status, loading: false, loaded: true, error: null });
  },

  openDialog: () => set({ dialogOpen: true }),
  closeDialog: () => set({ dialogOpen: false }),

  reset: () => {
    statusRequestSeq += 1;
    set({
      status: null,
      loading: false,
      loaded: false,
      error: null,
      dialogOpen: false,
    });
  },
}));
