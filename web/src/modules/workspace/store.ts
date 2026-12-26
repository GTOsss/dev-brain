import { create } from 'zustand';

export type WorkspacePanel = 'explorer' | 'ai';

interface WorkspaceState {
  activePanel: WorkspacePanel;
  sidebarVisible: boolean;
  setPanel: (panel: WorkspacePanel) => void;
  togglePanel: (panel: WorkspacePanel) => void;
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  activePanel: 'explorer',
  sidebarVisible: true,

  setPanel: (panel) => set({ activePanel: panel, sidebarVisible: true }),

  togglePanel: (panel) => {
    const { activePanel, sidebarVisible } = get();
    if (activePanel === panel && sidebarVisible) {
      set({ sidebarVisible: false });
    } else {
      set({ activePanel: panel, sidebarVisible: true });
    }
  },
}));
