import { create } from 'zustand';
import { api } from '@/shared/api/client';
import type { Project } from '@/shared/types';

const ACTIVE_PROJECT_KEY = 'ai-ide-active-project';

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
  load: () => Promise<void>;
  openProject: (path: string) => Promise<boolean>;
  pickAndOpenProject: () => Promise<boolean>;
  removeProject: (id: string) => Promise<void>;
  setActiveProject: (id: string | null) => void;
  reset: () => void;
}

export const useProjectsStore = create<ProjectsState>((set, get) => ({
  projects: [],
  activeProjectId: readStoredProjectId(),
  loading: false,
  error: null,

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

  openProject: async (rawPath) => {
    const path = rawPath.trim();
    if (!path) {
      set({ error: 'Укажите путь к папке проекта' });
      return false;
    }

    set({ loading: true, error: null });
    try {
      const project = await api<Project>('/projects', {
        method: 'POST',
        body: JSON.stringify({ path }),
      });
      const projects = get().projects;
      const nextProjects = projects.some((p) => p.id === project.id)
        ? projects.map((p) => (p.id === project.id ? project : p))
        : [project, ...projects];
      persistProjectId(project.id);
      set({ projects: nextProjects, activeProjectId: project.id, loading: false });
      return true;
    } catch (error) {
      set({
        loading: false,
        error: error instanceof Error ? error.message : 'Не удалось открыть проект',
      });
      return false;
    }
  },

  pickAndOpenProject: async () => {
    set({ loading: true, error: null });
    let selectedPath: string | null = null;
    try {
      const result = await api<{ path: string | null }>('/projects/pick-folder', {
        method: 'POST',
      });
      selectedPath = result.path;
    } catch (error) {
      set({
        loading: false,
        error:
          error instanceof Error
            ? error.message
            : 'Не удалось открыть системный диалог выбора папки',
      });
      return false;
    }

    if (!selectedPath) {
      set({ loading: false });
      return false;
    }
    return get().openProject(selectedPath);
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
    set({ projects: [], activeProjectId: null, loading: false, error: null });
  },
}));
