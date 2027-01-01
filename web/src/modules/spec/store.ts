import { create } from 'zustand';
import type { SpecProjectSettings } from '@dev-brain/language-core';
import { api } from '@/shared/api/client';
import type {
  ProjectFileContent,
  ProjectSpecFile,
  ProjectSpecSection,
  ProjectSpecTree,
} from '@/shared/types';
import type { MarkdownPreviewMode } from '@/modules/editor/store';
import { documentService } from '@/modules/editor/documents/documentService';
import { useProjectsStore } from '@/modules/projects/store';
import { findFirstSpecFile, normalizeSpecRelativePath, resolveSpecLink } from './links';

const SPEC_VIEWER_MODE_KEY = 'dev-brain:spec-viewer-mode';

/** Событие просьбы раскрыть файл `.spec/` в дереве `TasksPanel` (после `openPath`). */
export const SPEC_REVEAL_EVENT = 'dev-brain:spec-reveal';

function emitSpecReveal(relativePath: string) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(SPEC_REVEAL_EVENT, { detail: { relativePath } }));
}

function releaseSpecDocument(projectId: string, relativePath: string) {
  const project = useProjectsStore.getState().projects.find((item) => item.id === projectId);
  if (!project) return;
  void documentService.closeSpecDocument(project.id, project.path, `.spec/${relativePath}`);
}

function readViewMode(): MarkdownPreviewMode {
  try {
    const raw = localStorage.getItem(SPEC_VIEWER_MODE_KEY);
    if (raw === 'editor' || raw === 'split' || raw === 'preview') return raw;
  } catch {
    // localStorage может быть недоступен
  }
  return 'preview';
}

function writeViewMode(mode: MarkdownPreviewMode) {
  try {
    localStorage.setItem(SPEC_VIEWER_MODE_KEY, mode);
  } catch {
    // localStorage может быть недоступен
  }
}

function hasFile(sections: ProjectSpecSection[], relativePath: string | null): boolean {
  if (!relativePath) return false;
  return sections.some((section) => section.files.some((file) => file.relativePath === relativePath));
}

interface SpecState {
  projectId: string | null;
  loadedProjectId: string | null;
  sections: ProjectSpecSection[];
  loading: boolean;
  error: string | null;
  expanded: Record<string, boolean>;
  /** Открытые файлы спецификации (пути внутри `.spec/`, без дублей; порядок открытия). */
  openFiles: string[];
  /** Активный (показываемый в `SpecMainView`) файл из `openFiles`. */
  selectedPath: string | null;
  content: string;
  contentLoading: boolean;
  contentError: string | null;
  viewMode: MarkdownPreviewMode;
  /** Ожидающий запрос фокуса в редактируемую область спецификации (Enter/Esc из дерева). */
  editorFocusRequestId: number | null;

  load: (projectId: string | null, options?: { force?: boolean }) => Promise<void>;
  refresh: () => Promise<void>;
  selectFile: (relativePath: string) => Promise<void>;
  clearSelection: () => void;
  openPath: (rawPath: string) => Promise<boolean>;
  /** Закрыть файл из `openFiles`; активный закрывается с переходом к соседнему файлу. */
  closeFile: (rawPath: string) => Promise<void>;
  /** Переключить активный открытый файл спецификации по кругу. */
  switchFile: (direction: 'prev' | 'next') => Promise<boolean>;
  toggleSection: (sectionName: string) => void;
  setSectionExpanded: (sectionName: string, expanded: boolean) => void;
  expandAll: () => void;
  collapseAll: () => void;
  applyProjectSettings: (settings: SpecProjectSettings) => void;
  setViewMode: (mode: MarkdownPreviewMode) => void;
  requestEditorFocus: () => void;
  consumeEditorFocusRequest: (id: number) => void;
}

let loadSeq = 0;
let contentSeq = 0;
let editorFocusSeq = 0;

export const useSpecStore = create<SpecState>((set, get) => ({
  projectId: null,
  loadedProjectId: null,
  sections: [],
  loading: false,
  error: null,
  expanded: {},
  openFiles: [],
  selectedPath: null,
  content: '',
  contentLoading: false,
  contentError: null,
  viewMode: readViewMode(),
  editorFocusRequestId: null,

  load: async (projectId, options = {}) => {
    if (!projectId) {
      loadSeq += 1;
      contentSeq += 1;
      set({
        projectId: null,
        loadedProjectId: null,
        sections: [],
        loading: false,
        error: null,
        expanded: {},
        openFiles: [],
        selectedPath: null,
        content: '',
        contentLoading: false,
        contentError: null,
        editorFocusRequestId: null,
      });
      return;
    }
    const state = get();
    if (!options.force && state.projectId === projectId && state.loadedProjectId === projectId) {
      return;
    }
    const seq = ++loadSeq;
    const switching = state.projectId !== projectId;
    if (switching) contentSeq += 1;
    set({
      projectId,
      loading: true,
      error: null,
      ...(switching
        ? {
            sections: [],
            expanded: {},
            openFiles: [],
            selectedPath: null,
            content: '',
            contentLoading: false,
            contentError: null,
            editorFocusRequestId: null,
          }
        : {}),
    });
    try {
      const tree = await api<ProjectSpecTree>(`/projects/${projectId}/spec`);
      if (seq !== loadSeq || get().projectId !== projectId) return;
      set({
        sections: tree.sections,
        loading: false,
        error: null,
        loadedProjectId: projectId,
      });
      const current = get();
      const validOpenFiles = current.openFiles.filter((path) => hasFile(tree.sections, path));
      if (validOpenFiles.length !== current.openFiles.length) {
        set({ openFiles: validOpenFiles });
      }
      const selected = current.selectedPath;
      if (selected && hasFile(tree.sections, selected)) {
        if (!validOpenFiles.includes(selected)) {
          set({ openFiles: [...validOpenFiles, selected] });
        }
        if (options.force) await get().selectFile(selected);
        return;
      }
      const restore = validOpenFiles[0] ?? null;
      if (restore) {
        void get().selectFile(restore);
        return;
      }
      const first = findFirstSpecFile(tree.sections);
      if (first) {
        void get().selectFile(first.relativePath);
      } else {
        set({ selectedPath: null, content: '', contentLoading: false, contentError: null });
      }
    } catch (loadError) {
      if (seq !== loadSeq || get().projectId !== projectId) return;
      set({
        sections: [],
        loading: false,
        error: loadError instanceof Error ? loadError.message : 'Не удалось загрузить спецификацию',
        loadedProjectId: null,
      });
    }
  },

  refresh: async () => {
    const projectId = get().projectId;
    if (!projectId) return;
    await get().load(projectId, { force: true });
  },

  selectFile: async (rawPath) => {
    const projectId = get().projectId;
    const relativePath = normalizeSpecRelativePath(rawPath);
    if (!projectId || !relativePath) return;
    const seq = ++contentSeq;
    const sections = get().sections;
    const resolved = resolveSpecLink(sections, relativePath);
    const sectionName =
      resolved?.kind === 'file'
        ? resolved.section.name
        : resolved?.kind === 'section'
          ? resolved.section.name
          : null;
    const target = resolved?.kind === 'file' ? resolved.relativePath : relativePath;
    set((state) => ({
      selectedPath: target,
      openFiles: state.openFiles.includes(target) ? state.openFiles : [...state.openFiles, target],
      contentLoading: true,
      contentError: null,
      expanded:
        sectionName && state.expanded[sectionName] === false
          ? { ...state.expanded, [sectionName]: true }
          : state.expanded,
    }));
    try {
      const data = await api<ProjectFileContent>(
        `/projects/${projectId}/file?path=${encodeURIComponent(`.spec/${target}`)}`,
      );
      if (seq !== contentSeq || get().projectId !== projectId) return;
      set({
        content: data.binary || !data.content ? '' : data.content,
        contentLoading: false,
        contentError: null,
      });
    } catch (loadError) {
      if (seq !== contentSeq || get().projectId !== projectId) return;
      set({
        content: '',
        contentLoading: false,
        contentError:
          loadError instanceof Error
            ? loadError.message
            : 'Не удалось загрузить файл спецификации',
      });
    }
  },

  clearSelection: () => {
    // Выбор задачи / переход на карточку не закрывает вкладки спецификации:
    // список открытых файлов и активный файл сохраняются для возврата в раздел.
  },

  openPath: async (rawPath) => {
    const initialState = get();
    if (!initialState.projectId) return false;
    const relativePath = normalizeSpecRelativePath(rawPath);
    if (!relativePath) return false;
    if (
      initialState.loadedProjectId !== initialState.projectId ||
      initialState.sections.length === 0
    ) {
      await initialState.load(initialState.projectId);
    }
    const state = get();
    if (!state.projectId) return false;
    const resolved = resolveSpecLink(state.sections, relativePath);
    if (!resolved) return false;
    if (resolved.kind === 'file') {
      await state.selectFile(resolved.relativePath);
      emitSpecReveal(resolved.relativePath);
      return true;
    }
    set((current) => ({
      expanded: { ...current.expanded, [resolved.section.name]: true },
    }));
    const first = resolved.section.files[0];
    if (first) {
      await get().selectFile(first.relativePath);
      emitSpecReveal(first.relativePath);
    } else {
      contentSeq += 1;
      set({ selectedPath: null, content: '', contentLoading: false, contentError: null });
    }
    return true;
  },

  closeFile: async (rawPath) => {
    const projectId = get().projectId;
    const relativePath = normalizeSpecRelativePath(rawPath);
    if (!projectId || !relativePath) return;
    const state = get();
    const index = state.openFiles.indexOf(relativePath);
    if (index === -1) return;
    const nextOpenFiles = state.openFiles.filter((path) => path !== relativePath);
    const wasActive = state.selectedPath === relativePath;
    if (!wasActive) {
      set({ openFiles: nextOpenFiles });
      releaseSpecDocument(projectId, relativePath);
      return;
    }
    if (nextOpenFiles.length === 0) {
      contentSeq += 1;
      set({
        openFiles: [],
        selectedPath: null,
        content: '',
        contentLoading: false,
        contentError: null,
      });
      releaseSpecDocument(projectId, relativePath);
      return;
    }
    const nextPath = nextOpenFiles[Math.min(index, nextOpenFiles.length - 1)];
    if (!nextPath) {
      set({ openFiles: nextOpenFiles, selectedPath: null, content: '', contentLoading: false, contentError: null });
      releaseSpecDocument(projectId, relativePath);
      return;
    }
    set({ openFiles: nextOpenFiles });
    await get().selectFile(nextPath);
    releaseSpecDocument(projectId, relativePath);
    get().requestEditorFocus();
  },

  switchFile: async (direction) => {
    const state = get();
    const { openFiles, selectedPath } = state;
    if (openFiles.length === 0) return false;
    const step = direction === 'next' ? 1 : -1;
    const currentIndex = selectedPath ? openFiles.indexOf(selectedPath) : -1;
    const next =
      currentIndex === -1
        ? direction === 'next'
          ? openFiles[0]
          : openFiles[openFiles.length - 1]
        : openFiles[(currentIndex + step + openFiles.length) % openFiles.length];
    if (!next) return false;
    if (next === selectedPath) return false;
    await state.selectFile(next);
    return true;
  },

  toggleSection: (sectionName) => {
    set((state) => ({
      expanded: {
        ...state.expanded,
        [sectionName]: state.expanded[sectionName] === false,
      },
    }));
  },

  setSectionExpanded: (sectionName, expanded) => {
    set((state) => ({
      expanded: { ...state.expanded, [sectionName]: expanded },
    }));
  },

  expandAll: () => set({ expanded: {} }),

  collapseAll: () =>
    set((state) => ({
      expanded: Object.fromEntries(state.sections.map((section) => [section.name, false])),
    })),

  applyProjectSettings: (settings) => {
    if (
      settings.viewMode === 'editor' ||
      settings.viewMode === 'split' ||
      settings.viewMode === 'preview'
    ) {
      writeViewMode(settings.viewMode);
      set({ viewMode: settings.viewMode });
    }
  },

  setViewMode: (mode) => {
    writeViewMode(mode);
    set({ viewMode: mode });
  },

  requestEditorFocus: () => {
    editorFocusSeq += 1;
    set({ editorFocusRequestId: editorFocusSeq });
  },

  consumeEditorFocusRequest: (id) => {
    if (get().editorFocusRequestId === id) set({ editorFocusRequestId: null });
  },
}));
