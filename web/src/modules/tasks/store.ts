import { create } from 'zustand';
import type { TasksProjectSettings } from '@dev-brain/language-core';
import { api } from '@/shared/api/client';
import type {
  ProjectTask,
  ProjectTasksResponse,
  TaskStatus,
  TaskType,
} from '@/shared/types';
import { TASK_TYPES } from '@/shared/types';
import { documentService } from '@/modules/editor/documents/documentService';
import { editorModelService } from '@/modules/editor/monaco/modelService';
import { useEditorStore } from '@/modules/editor/store';
import { useProjectsStore } from '@/modules/projects/store';
import { useFileTreeStore } from '@/modules/projects/fileTreeStore';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { useSpecStore } from '@/modules/spec/store';
import {
  applyTaskContentToMeta,
  findTitleLineColumn,
} from './taskMeta';
import {
  filterTasksByStatus,
  normalizeTaskSort,
  normalizeTaskStatusFilter,
  sortTasks,
  toggleTaskStatusFilter,
  type TaskSort,
  type TaskStatusFilter,
} from './taskView';

const SORT_KEY = 'dev-brain:tasks-sort';
const FILTER_KEY = 'dev-brain:tasks-status-filter';

function readSort(): TaskSort {
  try {
    return normalizeTaskSort(localStorage.getItem(SORT_KEY)) ?? 'created';
  } catch {
    return 'created';
  }
}

function readStatusFilter(): TaskStatusFilter {
  try {
    const raw = localStorage.getItem(FILTER_KEY);
    if (!raw) return [];
    if (raw === 'all' || raw === 'draft' || raw === 'ready' || raw === 'in-progress' || raw === 'done') {
      return normalizeTaskStatusFilter(raw);
    }
    return normalizeTaskStatusFilter(JSON.parse(raw));
  } catch {
    // localStorage может быть недоступен или хранит некорректное значение
  }
  return [];
}

function persistString(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // localStorage может быть недоступен
  }
}

function persistStatusFilter(filter: TaskStatusFilter) {
  persistString(FILTER_KEY, JSON.stringify(filter));
}

function getActiveProjectFor(projectId: string | null) {
  if (!projectId) return null;
  return useProjectsStore.getState().projects.find((project) => project.id === projectId) ?? null;
}

type TaskDefaults = NonNullable<TasksProjectSettings['defaults']>;

/** Защитная фильтрация настроек новой задачи (вторая линия после Zod-валидации сервера). */
function sanitizeTaskDefaults(raw: unknown): TaskDefaults {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const source = raw as Record<string, unknown>;
  const result: TaskDefaults = {};
  if (source.status === 'draft' || source.status === 'ready' || source.status === 'done') {
    result.status = source.status;
  }
  if (
    typeof source.priority === 'number' &&
    Number.isInteger(source.priority) &&
    source.priority >= 1 &&
    source.priority <= 10
  ) {
    result.priority = source.priority;
  }
  if (typeof source.worktree === 'boolean') result.worktree = source.worktree;
  if (typeof source.type === 'string' && (TASK_TYPES as readonly string[]).includes(source.type)) {
    result.type = source.type as TaskType;
  }
  if (source.scope === null) {
    result.scope = null;
  } else if (
    typeof source.scope === 'string' &&
    source.scope.length <= 40 &&
    /^[a-z0-9._-]+$/.test(source.scope)
  ) {
    result.scope = source.scope;
  }
  if (typeof source.body === 'string') result.body = source.body;
  return result;
}

interface CreateTaskOptions {
  title?: string;
  spec?: string[];
  status?: TaskStatus;
  type?: TaskType;
  scope?: string | null;
  priority?: number;
  worktree?: boolean;
  body?: string;
}

interface TasksState {
  projectId: string | null;
  tasks: ProjectTask[];
  loading: boolean;
  error: string | null;
  sort: TaskSort;
  statusFilter: TaskStatusFilter;
  selectedTaskId: string | null;
  /** Путь узла `.spec/` под курсором в дереве режима «Всё» для создания задачи с привязкой. */
  specPathHint: string | null;
  /** Дефолтные параметры новой задачи из `tasks.defaults` настроек проекта. */
  taskDefaults: TaskDefaults;

  load: (projectId: string | null) => Promise<void>;
  refresh: () => Promise<void>;
  createTask: (options?: CreateTaskOptions) => Promise<void>;
  selectTask: (taskId: string | null, options?: { openFile?: boolean }) => Promise<void>;
  changeStatus: (taskId: string, status?: TaskStatus) => Promise<void>;
  setTaskWorktree: (taskId: string, worktree: boolean) => Promise<void>;
  updateTaskMeta: (
    taskId: string,
    patch: { type?: TaskType; scope?: string | null },
  ) => Promise<void>;
  deleteTask: (taskId: string) => Promise<void>;
  applyLiveTaskContent: (taskId: string, content: string) => void;
  applyProjectSettings: (settings: TasksProjectSettings) => void;
  setSort: (sort: TaskSort) => void;
  setStatusFilter: (filter: TaskStatusFilter) => void;
  toggleStatusFilter: (status: TaskStatus) => void;
  setSpecPathHint: (path: string | null) => void;
}

function syncTaskTabTitles(tasks: ProjectTask[]) {
  const editor = useEditorStore.getState();
  for (const task of tasks) {
    const tab = editor.tabs.find((item) => item.relativePath === task.path);
    if (!tab) continue;
    const name = task.title || task.id;
    if (tab.name !== name) editor.setTabName(tab.uri, name);
  }
}

async function patchTaskMetadata(
  projectId: string,
  task: ProjectTask,
  body: Record<string, unknown>,
): Promise<ProjectTask> {
  const editor = useEditorStore.getState();
  const tab = editor.tabs.find((item) => item.relativePath === task.path);
  const hasModel = Boolean(tab && editorModelService.has(tab.uri));
  if (tab && hasModel) {
    const saved = await documentService.saveUri(projectId, tab.uri);
    if (!saved.ok) {
      throw new Error(
        saved.conflict
          ? 'Файл задачи изменён на диске — сохраните или перезагрузите его и повторите'
          : 'Не удалось сохранить файл задачи перед изменением метаданных',
      );
    }
  }
  const updated = await api<ProjectTask>(
    `/projects/${projectId}/tasks/${encodeURIComponent(task.id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(body),
    },
  );
  if (tab && hasModel) {
    await documentService.reloadFromDisk(projectId, tab.uri);
  }
  return updated;
}

async function openTaskFile(task: ProjectTask, focusAtTitle = false) {
  const projectId = useProjectsStore.getState().activeProjectId;
  const project = getActiveProjectFor(projectId);
  if (!project) return false;
  const targetProjectId = project.id;
  useFileTreeStore.getState().openFile(task.path);
  const uri = await documentService.openFile(targetProjectId, project.path, task.path, {
    activate: true,
    displayName: task.title || task.id,
  });
  if (!uri) return false;
  if (focusAtTitle) {
    const model = editorModelService.getModel(uri);
    const position = model ? findTitleLineColumn(model.getValue()) : { line: 1, column: 1 };
    useEditorStore.getState().requestFocus(task.path, position);
  }
  return true;
}

export const useTasksStore = create<TasksState>((set, get) => ({
  projectId: null,
  tasks: [],
  loading: false,
  error: null,
  sort: readSort(),
  statusFilter: readStatusFilter(),
  selectedTaskId: null,
  specPathHint: null,
  taskDefaults: {},

  load: async (projectId) => {
    if (!projectId) {
      set({
        projectId: null,
        tasks: [],
        loading: false,
        error: null,
        selectedTaskId: null,
        specPathHint: null,
      });
      return;
    }
    if (get().projectId === projectId && get().loading) return;
    const switching = get().projectId !== projectId;
    set({
      projectId,
      loading: true,
      error: null,
      ...(switching ? { tasks: [], selectedTaskId: null, specPathHint: null } : {}),
    });
    try {
      const data = await api<ProjectTasksResponse>(`/projects/${projectId}/tasks`);
      if (get().projectId !== projectId) return;
      set((state) => ({
        tasks: data.tasks,
        loading: false,
        error: null,
        selectedTaskId:
          state.selectedTaskId && data.tasks.some((task) => task.id === state.selectedTaskId)
            ? state.selectedTaskId
            : null,
      }));
      syncTaskTabTitles(data.tasks);
    } catch (error) {
      if (get().projectId !== projectId) return;
      set({
        tasks: [],
        loading: false,
        error: error instanceof Error ? error.message : 'Не удалось загрузить задачи',
      });
    }
  },

  refresh: async () => {
    const projectId = get().projectId;
    if (!projectId) return;
    try {
      const data = await api<ProjectTasksResponse>(`/projects/${projectId}/tasks`);
      if (get().projectId !== projectId) return;
      set((state) => ({
        tasks: data.tasks,
        error: null,
        loading: false,
        selectedTaskId:
          state.selectedTaskId && data.tasks.some((task) => task.id === state.selectedTaskId)
            ? state.selectedTaskId
            : null,
      }));
      syncTaskTabTitles(data.tasks);
    } catch (error) {
      if (get().projectId !== projectId) return;
      set({
        error: error instanceof Error ? error.message : 'Не удалось обновить задачи',
      });
    }
  },

  createTask: async (options) => {
    const projectId = get().projectId;
    if (!projectId) return;
    const project = getActiveProjectFor(projectId);
    if (!project) return;
    const defaults = get().taskDefaults;
    const payload: Record<string, unknown> = {};
    const put = (key: string, value: unknown) => {
      if (value !== undefined) payload[key] = value;
    };
    // Явно переданные при создании поля имеют приоритет над настройками по умолчанию.
    put('status', options?.status ?? defaults.status);
    put('type', options?.type ?? defaults.type);
    put('scope', options?.scope !== undefined ? options.scope : defaults.scope);
    put('priority', options?.priority !== undefined ? options.priority : defaults.priority);
    put('worktree', options?.worktree !== undefined ? options.worktree : defaults.worktree);
    put('body', options?.body !== undefined ? options.body : defaults.body);
    put('title', options?.title);
    if (options?.spec && options.spec.length > 0) payload.spec = options.spec;
    try {
      const created = await api<ProjectTask>(`/projects/${projectId}/tasks`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (get().projectId !== projectId) return;
      const currentFilter = get().statusFilter;
      const shouldResetFilter =
        currentFilter.length > 0 && !currentFilter.includes(created.status);
      if (shouldResetFilter) persistStatusFilter([]);
      set((state) => ({
        tasks: [created, ...state.tasks.filter((task) => task.id !== created.id)],
        error: null,
        statusFilter: shouldResetFilter ? [] : state.statusFilter,
        selectedTaskId: created.id,
        specPathHint: null,
      }));
      useWorkspaceStore.getState().setTasksMainView('tasks');
      useSpecStore.getState().clearSelection();
      await openTaskFile(created, true);
      syncTaskTabTitles(get().tasks);
    } catch (error) {
      set({
        error: error instanceof Error ? error.message : 'Не удалось создать задачу',
      });
    }
  },

  selectTask: async (taskId, options = {}) => {
    if (!taskId) {
      set({ selectedTaskId: null });
      return;
    }
    const task = get().tasks.find((item) => item.id === taskId);
    if (!task) {
      set({ selectedTaskId: null });
      return;
    }
    set({ selectedTaskId: task.id });
    useWorkspaceStore.getState().setTasksMainView('tasks');
    useSpecStore.getState().clearSelection();
    if (options.openFile !== false) {
      await openTaskFile(task);
    }
  },

  changeStatus: async (taskId, status) => {
    const projectId = get().projectId;
    if (!projectId) return;
    const task = get().tasks.find((item) => item.id === taskId);
    if (!task) return;
    const nextStatus: TaskStatus = status ?? (task.status === 'done' ? 'ready' : 'done');
    if (nextStatus === task.status) return;
    try {
      const updated = await patchTaskMetadata(projectId, task, { status: nextStatus });
      if (get().projectId !== projectId) return;
      set((state) => ({
        tasks: state.tasks.map((item) => (item.id === updated.id ? updated : item)),
        selectedTaskId:
          state.selectedTaskId === updated.id ? updated.id : state.selectedTaskId,
        error: null,
      }));
      syncTaskTabTitles(get().tasks);
    } catch (error) {
      set({
        error: error instanceof Error ? error.message : 'Не удалось сменить статус задачи',
      });
    }
  },

  setTaskWorktree: async (taskId, worktree) => {
    const projectId = get().projectId;
    if (!projectId) return;
    const task = get().tasks.find((item) => item.id === taskId);
    if (!task || task.worktree === worktree) return;
    try {
      const updated = await patchTaskMetadata(projectId, task, { worktree });
      if (get().projectId !== projectId) return;
      set((state) => ({
        tasks: state.tasks.map((item) => (item.id === updated.id ? updated : item)),
        error: null,
      }));
      syncTaskTabTitles(get().tasks);
    } catch (error) {
      set({
        error: error instanceof Error ? error.message : 'Не удалось изменить флаг worktree',
      });
    }
  },

  updateTaskMeta: async (taskId, patch) => {
    const projectId = get().projectId;
    if (!projectId) return;
    const task = get().tasks.find((item) => item.id === taskId);
    if (!task) return;
    const body: Record<string, unknown> = {};
    if (patch.type !== undefined) body.type = patch.type;
    if (patch.scope !== undefined) body.scope = patch.scope ?? '';
    if (Object.keys(body).length === 0) return;
    try {
      const updated = await patchTaskMetadata(projectId, task, body);
      if (get().projectId !== projectId) return;
      set((state) => ({
        tasks: state.tasks.map((item) => (item.id === updated.id ? updated : item)),
        error: null,
      }));
      syncTaskTabTitles(get().tasks);
    } catch (error) {
      set({
        error:
          error instanceof Error ? error.message : 'Не удалось изменить метаданные задачи',
      });
    }
  },

  deleteTask: async (taskId) => {
    const projectId = get().projectId;
    if (!projectId) return;
    const task = get().tasks.find((item) => item.id === taskId);
    if (!task) return;
    try {
      await api<{ ok: boolean }>(
        `/projects/${projectId}/tasks/${encodeURIComponent(task.id)}`,
        { method: 'DELETE' },
      );
      if (get().projectId !== projectId) return;
      await documentService.deletePath(task.path);
      const state = get();
      const remaining = state.tasks.filter((item) => item.id !== task.id);
      const next =
        sortTasks(filterTasksByStatus(remaining, state.statusFilter), state.sort)[0] ??
        sortTasks(remaining, state.sort)[0] ??
        null;
      set({
        tasks: remaining,
        selectedTaskId: next?.id ?? null,
        error: null,
      });
      syncTaskTabTitles(remaining);
      if (next) {
        useWorkspaceStore.getState().setTasksMainView('tasks');
        useSpecStore.getState().clearSelection();
        await openTaskFile(next);
      }
    } catch (error) {
      set({
        error: error instanceof Error ? error.message : 'Не удалось удалить задачу',
      });
    }
  },

  applyLiveTaskContent: (taskId, content) => {
    set((state) => {
      const task = state.tasks.find((item) => item.id === taskId);
      if (!task) return state;
      const next = applyTaskContentToMeta(task, content);
      const changed =
        next.title !== task.title ||
        next.status !== task.status ||
        next.type !== task.type ||
        next.scope !== task.scope ||
        next.priority !== task.priority ||
        next.hasBody !== task.hasBody ||
        next.createdAt !== task.createdAt ||
        next.source !== task.source ||
        next.externalId !== task.externalId ||
        next.externalUrl !== task.externalUrl ||
        next.worktree !== task.worktree ||
        next.worktreeDone?.sessionId !== task.worktreeDone?.sessionId ||
        next.worktreeDone?.branch !== task.worktreeDone?.branch ||
        next.worktreeDone?.sessionTitle !== task.worktreeDone?.sessionTitle ||
        next.spec.length !== task.spec.length ||
        next.spec.some((item, index) => item !== task.spec[index]);
      if (!changed) return state;
      return {
        tasks: state.tasks.map((item) => (item.id === task.id ? next : item)),
      };
    });
    syncTaskTabTitles(get().tasks);
  },

  applyProjectSettings: (settings) => {
    const next: Partial<TasksState> = {};
    const nextSort = normalizeTaskSort(settings.sort);
    if (nextSort) {
      persistString(SORT_KEY, nextSort);
      next.sort = nextSort;
    }
    if (settings.statusFilter !== undefined) {
      const statusFilter = normalizeTaskStatusFilter(settings.statusFilter);
      persistStatusFilter(statusFilter);
      next.statusFilter = statusFilter;
    }
    next.taskDefaults = sanitizeTaskDefaults(settings.defaults);
    if (Object.keys(next).length > 0) set(next);
  },

  setSort: (sort) => {
    persistString(SORT_KEY, sort);
    set({ sort });
  },

  setStatusFilter: (filter) => {
    const next = normalizeTaskStatusFilter(filter);
    persistStatusFilter(next);
    set({ statusFilter: next });
  },

  toggleStatusFilter: (status) => {
    const next = toggleTaskStatusFilter(get().statusFilter, status);
    persistStatusFilter(next);
    set({ statusFilter: next });
  },

  setSpecPathHint: (path) => {
    if (get().specPathHint === path) return;
    set({ specPathHint: path });
  },
}));

// Live-обновление эффективных статусов задач (старт/завершение выполнения в AI-сессии):
// сервер шлёт `tasks:changed`, sessions store пробрасывает его DOM-событием.
if (typeof window !== 'undefined') {
  window.addEventListener('dev-brain:tasks-changed', (event) => {
    const detail = (event as CustomEvent<{ projectId?: string }>).detail;
    const state = useTasksStore.getState();
    if (!state.projectId) return;
    if (detail?.projectId && detail.projectId !== state.projectId) return;
    void state.refresh();
  });
  // Сохранение открытого md-файла задачи обновляет её `updatedAt` (mtime с сервера)
  // без ожидания polling/перезагрузки списка.
  window.addEventListener('dev-brain:task-saved', (event) => {
    const detail = (
      event as CustomEvent<{ projectId?: string; path?: string; mtimeMs?: number }>
    ).detail;
    if (!detail?.path || typeof detail.mtimeMs !== 'number') return;
    const state = useTasksStore.getState();
    if (!state.projectId) return;
    if (detail.projectId && detail.projectId !== state.projectId) return;
    const updatedAt = new Date(detail.mtimeMs).toISOString();
    let changed = false;
    const tasks = state.tasks.map((task) => {
      if (task.path !== detail.path || task.updatedAt === updatedAt) return task;
      changed = true;
      return { ...task, updatedAt };
    });
    if (changed) useTasksStore.setState({ tasks });
  });
}
