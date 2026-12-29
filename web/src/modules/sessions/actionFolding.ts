import { create } from 'zustand';
import type { Message, MessageAction } from '@/shared/types';

interface ActionFoldingState {
  /** Ключ действия (action.id) → раскрыто ли оно в таймлайне. */
  expanded: Record<string, boolean>;
  setOpen: (actionId: string, open: boolean) => void;
  setManyOpen: (actionIds: string[], open: boolean) => void;
}

export const useActionFoldingStore = create<ActionFoldingState>((set) => ({
  expanded: {},

  setOpen: (actionId, open) => {
    set((state) => {
      if (Boolean(state.expanded[actionId]) === open) return state;
      const expanded = { ...state.expanded };
      if (open) expanded[actionId] = true;
      else delete expanded[actionId];
      return { expanded };
    });
  },

  setManyOpen: (actionIds, open) => {
    if (actionIds.length === 0) return;
    set((state) => {
      const expanded = { ...state.expanded };
      for (const actionId of actionIds) {
        if (open) expanded[actionId] = true;
        else delete expanded[actionId];
      }
      return { expanded };
    });
  },
}));

/** Все действия харнесса, отображаемые в открытой AI-сессии (история + live). */
export function collectActionFoldIds(messages: Message[], liveActions: MessageAction[]): string[] {
  const ids = new Set<string>();
  for (const message of messages) {
    for (const action of message.actions ?? []) {
      if (action.id) ids.add(action.id);
    }
  }
  for (const action of liveActions) {
    if (action.id) ids.add(action.id);
  }
  return [...ids];
}

export function setAllHarnessActionsOpen(
  messages: Message[],
  liveActions: MessageAction[],
  open: boolean,
) {
  useActionFoldingStore
    .getState()
    .setManyOpen(collectActionFoldIds(messages, liveActions), open);
}
