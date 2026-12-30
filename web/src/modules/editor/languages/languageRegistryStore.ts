import { create } from 'zustand';
import { api } from '@/shared/api/client';
import type {
  LanguageDto,
  LanguageRegistrySnapshot,
  LanguageServerStatus,
  ProjectSettings,
} from '@dev-brain/language-core';

export interface ProviderStatusNotification {
  projectId?: string;
  packId: string;
  providerId: string;
  status: 'missing' | 'starting' | 'ready' | 'error' | 'stopped';
  message?: string;
  languageIds?: string[];
  updatedAt?: number;
}

interface LanguageRegistryState {
  snapshot: LanguageRegistrySnapshot | null;
  loading: boolean;
  error: string | null;
  lspState: 'disconnected' | 'connecting' | 'initializing' | 'connected';
  providerStatuses: Record<string, ProviderStatusNotification>;
  load: (projectId: string | null) => Promise<LanguageRegistrySnapshot | null>;
  setSnapshot: (snapshot: LanguageRegistrySnapshot | null) => void;
  updateProviderStatus: (entry: ProviderStatusNotification) => void;
  setSettings: (settings: ProjectSettings) => void;
  setLspState: (state: 'disconnected' | 'connecting' | 'initializing' | 'connected') => void;
  reset: () => void;
}

export function providerStatusKey(packId: string, providerId: string) {
  return `${packId}:${providerId}`;
}

export const useLanguageRegistryStore = create<LanguageRegistryState>((set, get) => ({
  snapshot: null,
  loading: false,
  error: null,
  lspState: 'disconnected',
  providerStatuses: {},

  load: async (projectId) => {
    if (!projectId) {
      set({ snapshot: null, error: null, loading: false, providerStatuses: {} });
      return null;
    }
    set({ loading: true, error: null });
    try {
      const snapshot = await api<LanguageRegistrySnapshot>(
        `/languages?projectId=${encodeURIComponent(projectId)}`,
      );
      if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.languages)) {
        throw new Error('Некорректный ответ реестра языков');
      }
      set({ snapshot, loading: false, error: null });
      return snapshot;
    } catch (error) {
      set({
        loading: false,
        error: error instanceof Error ? error.message : 'Не удалось загрузить реестр языков',
      });
      return null;
    }
  },

  setSnapshot: (snapshot) => {
    set({ snapshot });
  },

  updateProviderStatus: (entry) => {
    const key = providerStatusKey(entry.packId, entry.providerId);
    set((state) => ({
      providerStatuses: {
        ...state.providerStatuses,
        [key]: entry,
      },
      snapshot: state.snapshot
        ? {
            ...state.snapshot,
            languages: state.snapshot.languages.map((language) => ({
              ...language,
              servers: language.servers.map((server) =>
                server.packId === entry.packId && server.id === entry.providerId
                  ? { ...server, status: entry.status, message: entry.message }
                  : server,
              ),
            })),
          }
        : state.snapshot,
    }));
  },

  setSettings: (settings) => {
    const snapshot = get().snapshot;
    if (!snapshot) return;
    set({ snapshot: { ...snapshot, settings } });
  },

  setLspState: (lspState) => set({ lspState }),

  reset: () => {
    set({ snapshot: null, loading: false, error: null, providerStatuses: {}, lspState: 'disconnected' });
  },
}));

export function languageById(
  snapshot: LanguageRegistrySnapshot | null,
  languageId: string | null | undefined,
): LanguageDto | undefined {
  if (!snapshot || !languageId) return undefined;
  return snapshot.languages.find((language) => language.id === languageId);
}

export function serverStatusForLanguage(
  snapshot: LanguageRegistrySnapshot | null,
  languageId: string | null | undefined,
  statuses: Record<string, ProviderStatusNotification>,
): LanguageServerStatus[] {
  const language = languageById(snapshot, languageId);
  if (!language) return [];
  return language.servers.map((server) => {
    const live = statuses[providerStatusKey(server.packId, server.id)];
    return live ? { ...server, status: live.status, message: live.message } : server;
  });
}
