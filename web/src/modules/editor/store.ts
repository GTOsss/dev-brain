import { create } from 'zustand';

const EDITOR_SETTINGS_KEY = 'dev-brain-editor-settings-v1';

export type MarkdownPreviewMode = 'editor' | 'split' | 'preview';

export interface EditorSettings {
  theme: 'dev-brain-dark' | 'dev-brain-contrast';
  fontSize: number;
  lineHeight: number;
  fontFamily: string;
  tabSize: number;
  insertSpaces: boolean;
  minimap: boolean;
  wordWrapByLanguage: Record<string, boolean>;
  bracketPairColorization: boolean;
  guides: boolean;
  stickyScroll: boolean;
  semanticHighlighting: boolean;
  inlayHints: boolean;
  formatOnSave: boolean;
  codeActionsOnSave: boolean;
  largeFileThreshold: number;
  autoSave: boolean;
  /** Режим отображения Markdown-файлов: только исходник, рядом с превью или только превью. */
  markdownPreviewMode: MarkdownPreviewMode;
  /** Синхронизация вертикальной прокрутки редактора и Markdown-превью в split-режиме. */
  markdownScrollSync: boolean;
}

export const DEFAULT_EDITOR_SETTINGS: EditorSettings = {
  theme: 'dev-brain-dark',
  fontSize: 13,
  lineHeight: 20,
  fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, 'Courier New', monospace",
  tabSize: 2,
  insertSpaces: true,
  minimap: false,
  wordWrapByLanguage: {},
  bracketPairColorization: true,
  guides: true,
  stickyScroll: true,
  semanticHighlighting: true,
  inlayHints: true,
  formatOnSave: false,
  codeActionsOnSave: false,
  largeFileThreshold: 2 * 1024 * 1024,
  autoSave: true,
  markdownPreviewMode: 'split',
  markdownScrollSync: true,
};

function normalizeSettings(
  parsed: Partial<EditorSettings> & { wordWrap?: unknown },
): EditorSettings {
  // Старое глобальное значение wordWrap больше не используется — перенос строк хранится по языкам.
  delete parsed.wordWrap;
  const wordWrapByLanguage: Record<string, boolean> = {};
  if (parsed.wordWrapByLanguage && typeof parsed.wordWrapByLanguage === 'object') {
    for (const [languageId, enabled] of Object.entries(parsed.wordWrapByLanguage)) {
      if (enabled === true) wordWrapByLanguage[languageId] = true;
    }
  }
  const markdownPreviewMode: MarkdownPreviewMode =
    parsed.markdownPreviewMode === 'editor' ||
    parsed.markdownPreviewMode === 'split' ||
    parsed.markdownPreviewMode === 'preview'
      ? parsed.markdownPreviewMode
      : DEFAULT_EDITOR_SETTINGS.markdownPreviewMode;
  const markdownScrollSync =
    typeof parsed.markdownScrollSync === 'boolean'
      ? parsed.markdownScrollSync
      : DEFAULT_EDITOR_SETTINGS.markdownScrollSync;
  // Автосохранение в стиле WebStorm включено всегда; старое значение из localStorage игнорируем.
  return {
    ...DEFAULT_EDITOR_SETTINGS,
    ...parsed,
    wordWrapByLanguage,
    autoSave: true,
    markdownPreviewMode,
    markdownScrollSync,
  };
}

function readSettings(): EditorSettings {
  try {
    const raw = localStorage.getItem(EDITOR_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_EDITOR_SETTINGS };
    return normalizeSettings(JSON.parse(raw) as Partial<EditorSettings> & { wordWrap?: unknown });
  } catch {
    return { ...DEFAULT_EDITOR_SETTINGS };
  }
}

function persistSettings(settings: EditorSettings) {
  try {
    localStorage.setItem(EDITOR_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // localStorage недоступен
  }
}

export interface EditorTab {
  uri: string;
  relativePath: string;
  name: string;
}

export interface EditorConflict {
  uri: string;
  relativePath: string;
  kind: 'modified' | 'deleted';
  message: string;
  currentMtimeMs?: number;
  currentSize?: number;
  currentContent?: string | null;
  truncated?: boolean;
}

interface PersistedEditorState {
  tabs: string[];
  activeRelativePath: string | null;
}

function tabsStorageKey(projectId: string) {
  return `dev-brain-editor-tabs:${projectId}`;
}

export function readPersistedEditorState(projectId: string | null): PersistedEditorState {
  if (!projectId) return { tabs: [], activeRelativePath: null };
  try {
    const raw = localStorage.getItem(tabsStorageKey(projectId));
    if (!raw) return { tabs: [], activeRelativePath: null };
    const parsed = JSON.parse(raw) as Partial<PersistedEditorState>;
    return {
      tabs: Array.isArray(parsed.tabs) ? parsed.tabs.filter((item): item is string => typeof item === 'string') : [],
      activeRelativePath: typeof parsed.activeRelativePath === 'string' ? parsed.activeRelativePath : null,
    };
  } catch {
    return { tabs: [], activeRelativePath: null };
  }
}

function persistEditorState(projectId: string | null, tabs: EditorTab[], activeUri: string | null) {
  if (!projectId) return;
  try {
    const active = tabs.find((tab) => tab.uri === activeUri) ?? null;
    const payload: PersistedEditorState = {
      tabs: tabs.map((tab) => tab.relativePath),
      activeRelativePath: active?.relativePath ?? null,
    };
    localStorage.setItem(tabsStorageKey(projectId), JSON.stringify(payload));
  } catch {
    // localStorage недоступен
  }
}

interface EditorState {
  currentProjectId: string | null;
  tabs: EditorTab[];
  activeUri: string | null;
  dirty: Record<string, boolean>;
  conflicts: Record<string, EditorConflict>;
  errors: Record<string, string | null>;
  loading: Record<string, boolean>;
  settings: EditorSettings;
  statusMessage: string | null;
  cursor: { line: number; column: number } | null;
  outlineOpen: boolean;
  rapidSwitchMode: 'files' | 'symbols' | 'outline' | null;
  focusRequest: {
    id: number;
    relativePath: string | null;
    line?: number;
    column?: number;
  } | null;

  setProjectId: (projectId: string | null) => void;
  addTab: (tab: EditorTab, activate?: boolean) => void;
  closeTab: (uri: string) => EditorTab | null;
  replaceTabUri: (
    oldUri: string,
    newUri: string,
    newRelativePath: string,
    newName: string,
  ) => void;
  setTabName: (uri: string, name: string) => void;
  setActive: (uri: string | null) => void;
  requestFocus: (
    relativePath?: string | null,
    position?: { line: number; column?: number },
  ) => void;
  setDirty: (uri: string, dirty: boolean) => void;
  setConflict: (conflict: EditorConflict) => void;
  clearConflict: (uri: string) => void;
  setError: (key: string, error: string | null) => void;
  setLoading: (key: string, loading: boolean) => void;
  updateSettings: (patch: Partial<EditorSettings>) => void;
  applyProjectSettings: (settings: Partial<EditorSettings>) => void;
  setWordWrapForLanguage: (languageId: string, enabled: boolean) => void;
  resetSettings: () => void;
  setStatusMessage: (message: string | null) => void;
  setCursor: (cursor: { line: number; column: number } | null) => void;
  setOutlineOpen: (open: boolean) => void;
  setRapidSwitchMode: (mode: 'files' | 'symbols' | 'outline' | null) => void;
  resetProjectState: () => void;
}

export const useEditorStore = create<EditorState>((set, get) => ({
  currentProjectId: null,
  tabs: [],
  activeUri: null,
  dirty: {},
  conflicts: {},
  errors: {},
  loading: {},
  settings: readSettings(),
  statusMessage: null,
  cursor: null,
  // В WebStorm панель структуры файла по умолчанию скрыта (Alt+F1 → 3 включает/выключает).
  outlineOpen: false,
  rapidSwitchMode: null,
  focusRequest: null,

  setProjectId: (projectId) => set({ currentProjectId: projectId }),

  addTab: (tab, activate = true) => {
    const state = get();
    const exists = state.tabs.some((item) => item.uri === tab.uri);
    const tabs = exists
      ? state.tabs.map((item) => (item.uri === tab.uri ? { ...item, ...tab } : item))
      : [...state.tabs, tab];
    const activeUri = activate ? tab.uri : state.activeUri;
    set({ tabs, activeUri });
    persistEditorState(state.currentProjectId, tabs, activeUri);
  },

  closeTab: (uri) => {
    const state = get();
    const index = state.tabs.findIndex((tab) => tab.uri === uri);
    if (index === -1) return null;
    const tabs = state.tabs.filter((tab) => tab.uri !== uri);
    let activeUri = state.activeUri;
    let nextTab: EditorTab | null = null;
    if (activeUri === uri) {
      nextTab = tabs[Math.min(index, tabs.length - 1)] ?? null;
      activeUri = nextTab?.uri ?? null;
    }
    const dirty = { ...state.dirty };
    delete dirty[uri];
    const conflicts = { ...state.conflicts };
    delete conflicts[uri];
    const errors = { ...state.errors };
    delete errors[uri];
    set({ tabs, activeUri, dirty, conflicts, errors });
    persistEditorState(state.currentProjectId, tabs, activeUri);
    return nextTab;
  },

  replaceTabUri: (oldUri, newUri, newRelativePath, newName) => {
    const state = get();
    if (!state.tabs.some((tab) => tab.uri === oldUri)) return;
    const tabs = state.tabs.map((tab) =>
      tab.uri === oldUri
        ? { ...tab, uri: newUri, relativePath: newRelativePath, name: newName }
        : tab,
    );
    const activeUri = state.activeUri === oldUri ? newUri : state.activeUri;

    const dirty = { ...state.dirty };
    if (oldUri in dirty) {
      const value = dirty[oldUri];
      delete dirty[oldUri];
      dirty[newUri] = value;
    }

    const errors = { ...state.errors };
    if (oldUri in errors) {
      const value = errors[oldUri];
      delete errors[oldUri];
      errors[newUri] = value;
    }

    const conflicts = { ...state.conflicts };
    if (oldUri in conflicts) {
      const conflict = conflicts[oldUri];
      delete conflicts[oldUri];
      conflicts[newUri] = { ...conflict, uri: newUri, relativePath: newRelativePath };
    }

    set({ tabs, activeUri, dirty, errors, conflicts });
    persistEditorState(state.currentProjectId, tabs, activeUri);
  },

  setTabName: (uri, name) => {
    const state = get();
    const tab = state.tabs.find((item) => item.uri === uri);
    if (!tab || tab.name === name) return;
    const tabs = state.tabs.map((item) =>
      item.uri === uri ? { ...item, name } : item,
    );
    set({ tabs });
    persistEditorState(state.currentProjectId, tabs, state.activeUri);
  },

  setActive: (uri) => {
    const state = get();
    set({ activeUri: uri });
    persistEditorState(state.currentProjectId, state.tabs, uri);
  },

  requestFocus: (relativePath, position) => {
    set((state) => ({
      focusRequest: {
        id: (state.focusRequest?.id ?? 0) + 1,
        relativePath: relativePath ?? null,
        line: position?.line,
        column: position?.column,
      },
    }));
  },

  setDirty: (uri, dirty) => {
    set((state) => {
      if (Boolean(state.dirty[uri]) === dirty) return state;
      const next = { ...state.dirty };
      if (dirty) next[uri] = true;
      else delete next[uri];
      return { dirty: next };
    });
  },

  setConflict: (conflict) => {
    set((state) => ({ conflicts: { ...state.conflicts, [conflict.uri]: conflict } }));
  },

  clearConflict: (uri) => {
    set((state) => {
      if (!(uri in state.conflicts)) return state;
      const next = { ...state.conflicts };
      delete next[uri];
      return { conflicts: next };
    });
  },

  setError: (key, error) => {
    set((state) => {
      if ((state.errors[key] ?? null) === error) return state;
      const next = { ...state.errors };
      if (error) next[key] = error;
      else delete next[key];
      return { errors: next };
    });
  },

  setLoading: (key, loading) => {
    set((state) => {
      if (Boolean(state.loading[key]) === loading) return state;
      const next = { ...state.loading };
      if (loading) next[key] = true;
      else delete next[key];
      return { loading: next };
    });
  },

  updateSettings: (patch) => {
    const settings = { ...get().settings, ...patch };
    persistSettings(settings);
    set({ settings });
  },

  applyProjectSettings: (incoming) => {
    const settings = normalizeSettings({
      ...get().settings,
      ...incoming,
    });
    persistSettings(settings);
    set({ settings });
  },

  setWordWrapForLanguage: (languageId, enabled) => {
    const state = get();
    const wordWrapByLanguage = { ...state.settings.wordWrapByLanguage };
    if (enabled) wordWrapByLanguage[languageId] = true;
    else delete wordWrapByLanguage[languageId];
    const settings = { ...state.settings, wordWrapByLanguage };
    persistSettings(settings);
    set({ settings });
  },

  resetSettings: () => {
    persistSettings(DEFAULT_EDITOR_SETTINGS);
    set({ settings: { ...DEFAULT_EDITOR_SETTINGS, wordWrapByLanguage: {} } });
  },

  setStatusMessage: (message) => set({ statusMessage: message }),
  setCursor: (cursor) => set({ cursor }),
  setOutlineOpen: (open) => set({ outlineOpen: open }),
  setRapidSwitchMode: (mode) => set({ rapidSwitchMode: mode }),

  resetProjectState: () => {
    set({
      tabs: [],
      activeUri: null,
      dirty: {},
      conflicts: {},
      errors: {},
      loading: {},
      statusMessage: null,
      cursor: null,
      focusRequest: null,
    });
  },
}));
