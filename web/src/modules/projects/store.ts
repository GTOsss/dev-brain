import { create } from 'zustand';
import { ApiError, api } from '@/shared/api/client';
import type { Project } from '@/shared/types';

export type ProjectSystemFilesMode = 'create-missing' | 'overwrite';

export interface ProjectSystemFilesPrompt {
  /** Путь, выбранный пользователем для открытия. */
  path: string;
  /** Абсолютный путь проекта, который вернул сервер. */
  projectPath: string;
  existing: string[];
  missing: string[];
}

const ACTIVE_PROJECT_KEY = 'dev-brain-active-project';

function readStoredProjectId(): string | null {
  return localStorage.getItem(ACTIVE_PROJECT_KEY);
}

function persistProjectId(id: string | null) {
  if (id) localStorage.setItem(ACTIVE_PROJECT_KEY, id);
  else localStorage.removeItem(ACTIVE_PROJECT_KEY);
}

interface ProjectsState {
  projects: Project[];
  activeProjectId: string | null;
  loading: boolean;
  error: string | null;
  systemFilesPrompt: ProjectSystemFilesPrompt | null;
  load: () => Promise<void>;
  openProject: (path: string, systemFilesMode?: ProjectSystemFilesMode) => Promise<boolean>;
  resolveSystemFilesPrompt: (mode: ProjectSystemFilesMode) => Promise<boolean>;
  cancelSystemFilesPrompt: () => void;
  removeProject: (id: string) => Promise<void>;
  setActiveProject: (id: string | null) => void;
  reset: () => void;
}

export const useProjectsStore = create<ProjectsState>((set, get) => ({
  projects: [],
  activeProjectId: readStoredProjectId(),
  loading: false,
  error: null,
  systemFilesPrompt: null,

  load: async () => {
    set({ loading: true, error: null });
    try {
      const projects = await api<Project[]>('/projects');
      const current = get().activeProjectId;
      const active = current && projects.some((p) => p.id === current)
        ? current
        : projects[0]?.id ?? null;
      persistProjectId(active);
      set({ projects, activeProjectId: active, loading: false });
    } catch (error) {
      set({
        loading: false,
        error: error instanceof Error ? error.message : 'Не удалось загрузить проекты',
      });
    }
  },

  openProject: async (rawPath, systemFilesMode) => {
    const path = rawPath.trim();
    if (!path) {
      set({ error: 'Укажите путь к папке проекта' });
      return false;
    }

    set({ loading: true, error: null });
    try {
      const project = await api<Project>('/projects', {
        method: 'POST',
        body: JSON.stringify({
          path,
          ...(systemFilesMode ? { systemFilesMode } : {}),
        }),
      });
      const projects = get().projects;
      const nextProjects = projects.some((p) => p.id === project.id)
        ? projects.map((p) => (p.id === project.id ? project : p))
        : [project, ...projects];
      persistProjectId(project.id);
      set({
        projects: nextProjects,
        activeProjectId: project.id,
        loading: false,
        systemFilesPrompt: null,
      });
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.data?.code === 'SYSTEM_FILES_EXIST') {
        set({
          loading: false,
          error: null,
          systemFilesPrompt: {
            path,
            projectPath: typeof error.data.path === 'string' ? error.data.path : path,
            existing: Array.isArray(error.data.existing) ? error.data.existing : [],
            missing: Array.isArray(error.data.missing) ? error.data.missing : [],
          },
        });
        return false;
      }
      set({
        loading: false,
        error: error instanceof Error ? error.message : 'Не удалось открыть проект',
      });
      return false;
    }
  },

  resolveSystemFilesPrompt: async (mode) => {
    const prompt = get().systemFilesPrompt;
    if (!prompt) return false;
    return get().openProject(prompt.path, mode);
  },

  cancelSystemFilesPrompt: () => {
    set({ systemFilesPrompt: null, error: null });
  },

  removeProject: async (id) => {
    try {
      await api(`/projects/${id}`, { method: 'DELETE' });
      const rest = get().projects.filter((p) => p.id !== id);
      let active = get().activeProjectId;
      if (active === id) {
        active = rest[0]?.id ?? null;
        persistProjectId(active);
      }
      set({ projects: rest, activeProjectId: active, error: null });
    } catch (error) {
      set({ error: error instanceof Error ? error.message : 'Не удалось удалить проект' });
    }
  },

  setActiveProject: (id) => {
    persistProjectId(id);
    set({ activeProjectId: id });
  },

  reset: () => {
    persistProjectId(null);
    set({
      projects: [],
      activeProjectId: null,
      loading: false,
      error: null,
      systemFilesPrompt: null,
    });
  },
}));
