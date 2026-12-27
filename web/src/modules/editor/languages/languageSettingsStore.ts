import { create } from 'zustand';

interface LanguageSettingsDialogState {
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
}

export const useLanguageSettingsDialogStore = create<LanguageSettingsDialogState>((set, get) => ({
  open: false,
  setOpen: (open) => set({ open }),
  toggle: () => set({ open: !get().open }),
}));
