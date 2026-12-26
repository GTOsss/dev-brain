import { create } from 'zustand';
import { api, getToken, setToken } from '@/shared/api/client';
import type { User } from '@/shared/types';

interface AuthState {
  token: string | null;
  user: User | null;
  loading: boolean;
  initialized: boolean;
  error: string | null;
  init: () => Promise<void>;
  login: (username: string, password: string) => Promise<boolean>;
  logout: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  token: getToken(),
  user: null,
  loading: false,
  initialized: false,
  error: null,

  init: async () => {
    const token = getToken();
    if (!token) {
      set({ initialized: true });
      return;
    }
    set({ loading: true });
    try {
      const user = await api<User>('/auth/me');
      set({ user, token, loading: false, initialized: true });
    } catch {
      setToken(null);
      set({ token: null, user: null, loading: false, initialized: true });
    }
  },

  login: async (username, password) => {
    set({ loading: true, error: null });
    try {
      const result = await api<{ token: string; user: User }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      setToken(result.token);
      set({
        token: result.token,
        user: result.user,
        loading: false,
        initialized: true,
        error: null,
      });
      return true;
    } catch (error) {
      set({
        loading: false,
        error: error instanceof Error ? error.message : 'Ошибка входа',
      });
      return false;
    }
  },

  logout: () => {
    setToken(null);
    set({ token: null, user: null, error: null });
  },
}));
