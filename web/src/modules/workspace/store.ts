import { create } from 'zustand';

export type WorkspacePanel = 'explorer' | 'ai' | 'commit';

type RegularWorkspacePanel = 'explorer' | 'ai';

const AUTO_SCROLL_KEY = 'ai-ide:auto-scroll';
const ACTIVE_PANEL_KEY = 'ai-ide:active-panel';
const RAW_TOOLS_KEY = 'ai-ide:raw-tools';
const FULL_WIDTH_KEY = 'ai-ide:chat-full-width';
const BLOCK_HEIGHT_UNLIMITED_KEY = 'ai-ide:block-height-unlimited';
const ALWAYS_OPEN_ACTIONS_KEY = 'ai-ide:always-open-actions';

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

function readActivePanel(): WorkspacePanel {
  try {
    const raw = localStorage.getItem(ACTIVE_PANEL_KEY);
    return raw === 'ai' || raw === 'explorer' ? raw : 'explorer';
  } catch {
    return 'explorer';
  }
}

/** Сохраняем только обычные панели, чтобы после F5 открывался тот же экран. */
function writeActivePanel(panel: WorkspacePanel) {
  if (panel !== 'ai' && panel !== 'explorer') return;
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
  autoScroll: boolean;
  rawTools: boolean;
  fullWidth: boolean;
  blockHeightUnlimited: boolean;
  alwaysOpenActions: boolean;
  setPanel: (panel: WorkspacePanel) => void;
  togglePanel: (panel: WorkspacePanel) => void;
  openCommitPanel: () => void;
  closeCommitPanel: () => void;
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
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  activePanel: readActivePanel(),
  sidebarVisible: true,
  commitReturn: null,
  autoScroll: readAutoScroll(),
  rawTools: readRawTools(),
  fullWidth: readFullWidth(),
  blockHeightUnlimited: readBlockHeightUnlimited(),
  alwaysOpenActions: readAlwaysOpenActions(),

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
