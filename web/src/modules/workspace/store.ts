import { create } from 'zustand';
import type { WorkspaceProjectSettings } from '@dev-brain/language-core';
import {
  cycleSpecViewMode,
  isSpecViewMode,
  type SpecViewMode,
} from '@/modules/spec/view';
import {
  cycleAiSessionsViewMode,
  isAiSessionsViewMode,
  type AiSessionsViewMode,
} from '@/modules/sessions/view';

export type WorkspacePanel = 'explorer' | 'ai' | 'commit' | 'tasks' | 'history';
export type TasksMainView = 'tasks' | 'spec';

type RegularWorkspacePanel = 'explorer' | 'ai' | 'tasks' | 'history';

const REGULAR_PANELS: readonly RegularWorkspacePanel[] = [
  'explorer',
  'ai',
  'tasks',
  'history',
];
const SIDEBAR_PANELS: readonly WorkspacePanel[] = [
  'explorer',
  'ai',
  'commit',
  'tasks',
  'history',
];

const AUTO_SCROLL_KEY = 'dev-brain:auto-scroll';
const ACTIVE_PANEL_KEY = 'dev-brain:active-panel';
const TASKS_SIDEBAR_VIEW_KEY = 'dev-brain:tasks-sidebar-view';
const TASKS_MAIN_VIEW_KEY = 'dev-brain:tasks-main-view';
const SPEC_PICKER_VIEW_KEY = 'dev-brain:spec-picker-view';
const AI_SESSIONS_VIEW_KEY = 'dev-brain:ai-sessions-view';
const RAW_TOOLS_KEY = 'dev-brain:raw-tools';
const FULL_WIDTH_KEY = 'dev-brain:chat-full-width';
const BLOCK_HEIGHT_UNLIMITED_KEY = 'dev-brain:block-height-unlimited';
const ALWAYS_OPEN_ACTIONS_KEY = 'dev-brain:always-open-actions';
const FOCUS_ZONE_HIGHLIGHT_KEY = 'dev-brain:focus-zone-highlight';
const SIDEBAR_WIDTHS_KEY = 'dev-brain:sidebar-widths';
const SPEC_PICKER_WIDTH_KEY = 'dev-brain:spec-picker-width';

/** Шаг изменения ширины панели хоткеем Ctrl+Shift+Alt+←/→. */
export const PANEL_WIDTH_STEP = 24;
export const DEFAULT_SIDEBAR_WIDTH = 288;
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 560;
export const DEFAULT_SPEC_PICKER_WIDTH = 288;
export const MIN_SPEC_PICKER_WIDTH = 200;
export const MAX_SPEC_PICKER_WIDTH = 520;

function clampWidth(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function readNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return fallback;
    return clampWidth(parsed, min, max);
  } catch {
    return fallback;
  }
}

function writeNumber(key: string, value: number) {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // localStorage может быть недоступен
  }
}

function readSidebarWidths(): Record<WorkspacePanel, number> {
  const defaults: Record<WorkspacePanel, number> = {
    explorer: DEFAULT_SIDEBAR_WIDTH,
    ai: DEFAULT_SIDEBAR_WIDTH,
    commit: DEFAULT_SIDEBAR_WIDTH,
    tasks: DEFAULT_SIDEBAR_WIDTH,
    history: DEFAULT_SIDEBAR_WIDTH,
  };
  try {
    const raw = localStorage.getItem(SIDEBAR_WIDTHS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<Record<WorkspacePanel, unknown>>;
    for (const panel of SIDEBAR_PANELS) {
      const value = parsed[panel];
      if (typeof value === 'number' && Number.isFinite(value)) {
        defaults[panel] = clampWidth(value, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH);
      }
    }
  } catch {
    // некорректный JSON или localStorage недоступен
  }
  return defaults;
}

function writeSidebarWidths(widths: Record<WorkspacePanel, number>) {
  try {
    localStorage.setItem(SIDEBAR_WIDTHS_KEY, JSON.stringify(widths));
  } catch {
    // localStorage может быть недоступен
  }
}

function readAutoScroll(): boolean {
  try {
    return localStorage.getItem(AUTO_SCROLL_KEY) !== 'false';
  } catch {
    return true;
  }
}

function writeAutoScroll(value: boolean) {
  try {
    localStorage.setItem(AUTO_SCROLL_KEY, value ? 'true' : 'false');
  } catch {
    // localStorage может быть недоступен
  }
}

function readRawTools(): boolean {
  try {
    return localStorage.getItem(RAW_TOOLS_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeRawTools(value: boolean) {
  try {
    localStorage.setItem(RAW_TOOLS_KEY, value ? 'true' : 'false');
  } catch {
    // localStorage может быть недоступен
  }
}

function readBoolean(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw === 'true';
  } catch {
    return fallback;
  }
}

function writeBoolean(key: string, value: boolean) {
  try {
    localStorage.setItem(key, value ? 'true' : 'false');
  } catch {
    // localStorage может быть недоступен
  }
}

function readFullWidth(): boolean {
  return readBoolean(FULL_WIDTH_KEY, false);
}

function readBlockHeightUnlimited(): boolean {
  return readBoolean(BLOCK_HEIGHT_UNLIMITED_KEY, false);
}

function readAlwaysOpenActions(): boolean {
  return readBoolean(ALWAYS_OPEN_ACTIONS_KEY, false);
}

function readFocusZoneHighlight(): boolean {
  return readBoolean(FOCUS_ZONE_HIGHLIGHT_KEY, true);
}

function readSpecViewMode(key: string): SpecViewMode {
  try {
    const raw = localStorage.getItem(key);
    if (isSpecViewMode(raw)) return raw;
  } catch {
    // localStorage может быть недоступен
  }
  return 'all';
}

function readAiSessionsViewMode(): AiSessionsViewMode {
  try {
    const raw = localStorage.getItem(AI_SESSIONS_VIEW_KEY);
    if (isAiSessionsViewMode(raw)) return raw;
  } catch {
    // localStorage может быть недоступен
  }
  return 'all';
}

function readTasksMainView(): TasksMainView {
  try {
    return localStorage.getItem(TASKS_MAIN_VIEW_KEY) === 'spec' ? 'spec' : 'tasks';
  } catch {
    return 'tasks';
  }
}

function writeString(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // localStorage может быть недоступен
  }
}

function isRegularPanel(panel: unknown): panel is RegularWorkspacePanel {
  return typeof panel === 'string' && (REGULAR_PANELS as readonly string[]).includes(panel);
}

function readActivePanel(): WorkspacePanel {
  try {
    const raw = localStorage.getItem(ACTIVE_PANEL_KEY);
    // Старая отдельная панель «Спецификация» теперь часть объединённой панели «Задачи и спецификация».
    if (raw === 'spec') return 'tasks';
    return isRegularPanel(raw) ? raw : 'explorer';
  } catch {
    return 'explorer';
  }
}

/** Сохраняем только обычные панели, чтобы после F5 открывался тот же экран. */
function writeActivePanel(panel: WorkspacePanel) {
  if (!isRegularPanel(panel)) return;
  try {
    localStorage.setItem(ACTIVE_PANEL_KEY, panel);
  } catch {
    // localStorage может быть недоступен
  }
}

interface CommitReturnState {
  panel: RegularWorkspacePanel;
  sidebarVisible: boolean;
}

interface WorkspaceState {
  activePanel: WorkspacePanel;
  sidebarVisible: boolean;
  commitReturn: CommitReturnState | null;
  tasksSidebarView: SpecViewMode;
  tasksMainView: TasksMainView;
  specPickerView: SpecViewMode;
  aiSessionsView: AiSessionsViewMode;
  autoScroll: boolean;
  rawTools: boolean;
  fullWidth: boolean;
  blockHeightUnlimited: boolean;
  alwaysOpenActions: boolean;
  focusZoneHighlight: boolean;
  sidebarWidths: Record<WorkspacePanel, number>;
  specPickerWidth: number;
  applyProjectSettings: (settings: WorkspaceProjectSettings) => void;
  setPanel: (panel: WorkspacePanel) => void;
  togglePanel: (panel: WorkspacePanel) => void;
  openCommitPanel: () => void;
  closeCommitPanel: () => void;
  setTasksSidebarView: (view: SpecViewMode) => void;
  cycleTasksSidebarView: (direction: 'prev' | 'next') => void;
  setTasksMainView: (view: TasksMainView) => void;
  setSpecPickerView: (view: SpecViewMode) => void;
  cycleSpecPickerView: (direction: 'prev' | 'next') => void;
  setAiSessionsView: (view: AiSessionsViewMode) => void;
  cycleAiSessionsView: (direction: 'prev' | 'next') => void;
  setAutoScroll: (value: boolean) => void;
  toggleAutoScroll: () => void;
  setRawTools: (value: boolean) => void;
  toggleRawTools: () => void;
  setFullWidth: (value: boolean) => void;
  toggleFullWidth: () => void;
  setBlockHeightUnlimited: (value: boolean) => void;
  toggleBlockHeightUnlimited: () => void;
  setAlwaysOpenActions: (value: boolean) => void;
  toggleAlwaysOpenActions: () => void;
  setFocusZoneHighlight: (value: boolean) => void;
  toggleFocusZoneHighlight: () => void;
  adjustSidebarWidth: (panel: WorkspacePanel, delta: number) => void;
  adjustSpecPickerWidth: (delta: number) => void;
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  activePanel: readActivePanel(),
  sidebarVisible: true,
  commitReturn: null,
  ...(() => {
    const sidebarView = readSpecViewMode(TASKS_SIDEBAR_VIEW_KEY);
    return {
      tasksSidebarView: sidebarView,
      tasksMainView:
        sidebarView === 'tasks'
          ? ('tasks' as TasksMainView)
          : sidebarView === 'spec'
            ? ('spec' as TasksMainView)
            : readTasksMainView(),
      specPickerView: readSpecViewMode(SPEC_PICKER_VIEW_KEY),
      aiSessionsView: readAiSessionsViewMode(),
    };
  })(),
  autoScroll: readAutoScroll(),
  rawTools: readRawTools(),
  fullWidth: readFullWidth(),
  blockHeightUnlimited: readBlockHeightUnlimited(),
  alwaysOpenActions: readAlwaysOpenActions(),
  focusZoneHighlight: readFocusZoneHighlight(),
  sidebarWidths: readSidebarWidths(),
  specPickerWidth: readNumber(
    SPEC_PICKER_WIDTH_KEY,
    DEFAULT_SPEC_PICKER_WIDTH,
    MIN_SPEC_PICKER_WIDTH,
    MAX_SPEC_PICKER_WIDTH,
  ),

  applyProjectSettings: (settings) => {
    const current = get();
    const next: Partial<WorkspaceState> = {};

    if (typeof settings.autoScroll === 'boolean') {
      writeAutoScroll(settings.autoScroll);
      next.autoScroll = settings.autoScroll;
    }
    if (typeof settings.rawTools === 'boolean') {
      writeRawTools(settings.rawTools);
      next.rawTools = settings.rawTools;
    }
    if (typeof settings.fullWidth === 'boolean') {
      writeBoolean(FULL_WIDTH_KEY, settings.fullWidth);
      next.fullWidth = settings.fullWidth;
    }
    if (typeof settings.blockHeightUnlimited === 'boolean') {
      writeBoolean(BLOCK_HEIGHT_UNLIMITED_KEY, settings.blockHeightUnlimited);
      next.blockHeightUnlimited = settings.blockHeightUnlimited;
    }
    if (typeof settings.alwaysOpenActions === 'boolean') {
      writeBoolean(ALWAYS_OPEN_ACTIONS_KEY, settings.alwaysOpenActions);
      next.alwaysOpenActions = settings.alwaysOpenActions;
    }
    if (typeof settings.focusZoneHighlight === 'boolean') {
      writeBoolean(FOCUS_ZONE_HIGHLIGHT_KEY, settings.focusZoneHighlight);
      next.focusZoneHighlight = settings.focusZoneHighlight;
    }
    if (settings.sidebarWidths) {
      const widths = { ...current.sidebarWidths };
      for (const panel of SIDEBAR_PANELS) {
        const value = settings.sidebarWidths[panel];
        if (typeof value === 'number' && Number.isFinite(value)) {
          widths[panel] = clampWidth(value, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH);
        }
      }
      writeSidebarWidths(widths);
      next.sidebarWidths = widths;
    }
    if (typeof settings.specPickerWidth === 'number' && Number.isFinite(settings.specPickerWidth)) {
      const width = clampWidth(
        settings.specPickerWidth,
        MIN_SPEC_PICKER_WIDTH,
        MAX_SPEC_PICKER_WIDTH,
      );
      writeNumber(SPEC_PICKER_WIDTH_KEY, width);
      next.specPickerWidth = width;
    }
    if (isSpecViewMode(settings.tasksSidebarView)) {
      writeString(TASKS_SIDEBAR_VIEW_KEY, settings.tasksSidebarView);
      next.tasksSidebarView = settings.tasksSidebarView;
    }
    if (settings.tasksMainView === 'tasks' || settings.tasksMainView === 'spec') {
      writeString(TASKS_MAIN_VIEW_KEY, settings.tasksMainView);
      next.tasksMainView = settings.tasksMainView;
    }
    if (isSpecViewMode(settings.specPickerView)) {
      writeString(SPEC_PICKER_VIEW_KEY, settings.specPickerView);
      next.specPickerView = settings.specPickerView;
    }
    if (isAiSessionsViewMode(settings.aiSessionsView)) {
      writeString(AI_SESSIONS_VIEW_KEY, settings.aiSessionsView);
      next.aiSessionsView = settings.aiSessionsView;
    }
    if (Object.keys(next).length > 0) set(next);
  },

  setAutoScroll: (value) => {
    writeAutoScroll(value);
    set({ autoScroll: value });
  },

  toggleAutoScroll: () => {
    get().setAutoScroll(!get().autoScroll);
  },

  setRawTools: (value) => {
    writeRawTools(value);
    set({ rawTools: value });
  },

  toggleRawTools: () => {
    get().setRawTools(!get().rawTools);
  },

  setFullWidth: (value) => {
    writeBoolean(FULL_WIDTH_KEY, value);
    set({ fullWidth: value });
  },

  toggleFullWidth: () => {
    get().setFullWidth(!get().fullWidth);
  },

  setBlockHeightUnlimited: (value) => {
    writeBoolean(BLOCK_HEIGHT_UNLIMITED_KEY, value);
    set({ blockHeightUnlimited: value });
  },

  toggleBlockHeightUnlimited: () => {
    get().setBlockHeightUnlimited(!get().blockHeightUnlimited);
  },

  setAlwaysOpenActions: (value) => {
    writeBoolean(ALWAYS_OPEN_ACTIONS_KEY, value);
    set({ alwaysOpenActions: value });
  },

  toggleAlwaysOpenActions: () => {
    get().setAlwaysOpenActions(!get().alwaysOpenActions);
  },

  setFocusZoneHighlight: (value) => {
    writeBoolean(FOCUS_ZONE_HIGHLIGHT_KEY, value);
    set({ focusZoneHighlight: value });
  },

  toggleFocusZoneHighlight: () => {
    get().setFocusZoneHighlight(!get().focusZoneHighlight);
  },

  adjustSidebarWidth: (panel, delta) => {
    const widths = get().sidebarWidths;
    const current = widths[panel];
    const next = clampWidth(
      current + delta,
      MIN_SIDEBAR_WIDTH,
      MAX_SIDEBAR_WIDTH,
    );
    if (next === current) return;
    const updated = { ...widths, [panel]: next };
    writeSidebarWidths(updated);
    set({ sidebarWidths: updated });
  },

  setTasksSidebarView: (view) => {
    writeString(TASKS_SIDEBAR_VIEW_KEY, view);
    if (view === 'tasks') {
      writeString(TASKS_MAIN_VIEW_KEY, 'tasks');
      set({ tasksSidebarView: view, tasksMainView: 'tasks' });
      return;
    }
    if (view === 'spec') {
      writeString(TASKS_MAIN_VIEW_KEY, 'spec');
      set({ tasksSidebarView: view, tasksMainView: 'spec' });
      return;
    }
    set({ tasksSidebarView: view });
  },

  cycleTasksSidebarView: (direction) => {
    get().setTasksSidebarView(
      cycleSpecViewMode(get().tasksSidebarView, direction),
    );
  },

  setTasksMainView: (view) => {
    if (get().tasksMainView === view) return;
    writeString(TASKS_MAIN_VIEW_KEY, view);
    set({ tasksMainView: view });
  },

  setSpecPickerView: (view) => {
    writeString(SPEC_PICKER_VIEW_KEY, view);
    set({ specPickerView: view });
  },

  cycleSpecPickerView: (direction) => {
    get().setSpecPickerView(cycleSpecViewMode(get().specPickerView, direction));
  },

  setAiSessionsView: (view) => {
    writeString(AI_SESSIONS_VIEW_KEY, view);
    set({ aiSessionsView: view });
  },

  cycleAiSessionsView: (direction) => {
    get().setAiSessionsView(cycleAiSessionsViewMode(get().aiSessionsView, direction));
  },

  adjustSpecPickerWidth: (delta) => {
    const current = get().specPickerWidth;
    const next = clampWidth(
      current + delta,
      MIN_SPEC_PICKER_WIDTH,
      MAX_SPEC_PICKER_WIDTH,
    );
    if (next === current) return;
    writeNumber(SPEC_PICKER_WIDTH_KEY, next);
    set({ specPickerWidth: next });
  },

  setPanel: (panel) => {
    if (panel === 'commit') {
      get().openCommitPanel();
      return;
    }
    writeActivePanel(panel);
    set({ activePanel: panel, sidebarVisible: true, commitReturn: null });
  },

  togglePanel: (panel) => {
    if (panel === 'commit') {
      if (get().activePanel === 'commit') {
        get().closeCommitPanel();
      } else {
        get().openCommitPanel();
      }
      return;
    }

    const { activePanel, sidebarVisible } = get();
    if (activePanel === panel && sidebarVisible) {
      set({ sidebarVisible: false });
    } else {
      writeActivePanel(panel);
      set({ activePanel: panel, sidebarVisible: true, commitReturn: null });
    }
  },

  openCommitPanel: () => {
    const state = get();
    if (state.activePanel === 'commit') {
      set({ sidebarVisible: true });
      return;
    }
    set({
      commitReturn: {
        panel: state.activePanel as RegularWorkspacePanel,
        sidebarVisible: state.sidebarVisible,
      },
      activePanel: 'commit',
      sidebarVisible: true,
    });
  },

  closeCommitPanel: () => {
    const state = get();
    const target = state.commitReturn;
    if (target) {
      writeActivePanel(target.panel);
      set({
        activePanel: target.panel,
        sidebarVisible: target.sidebarVisible,
        commitReturn: null,
      });
      return;
    }
    writeActivePanel('explorer');
    set({ activePanel: 'explorer', sidebarVisible: true, commitReturn: null });
  },
}));
