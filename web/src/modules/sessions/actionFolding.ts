import { create } from 'zustand';
import type { Message, MessageAction, MessageTimelineSegment } from '@/shared/types';

export interface ReasoningFoldCommand {
  open: boolean;
  nonce: number;
}

interface ActionFoldingState {
  /** Ключ действия (action.id) → раскрыто ли оно в таймлайне. */
  expanded: Record<string, boolean>;
  /** Ключ объединяющего аккордеона деталей harness → раскрыт ли он вручную/командой. */
  accordions: Record<string, boolean>;
  /** Последняя команда «раскрыть/свернуть все рассуждения» для смонтированных ReasoningBlock. */
  reasoningCommand: ReasoningFoldCommand | null;
  setOpen: (actionId: string, open: boolean) => void;
  setManyOpen: (actionIds: string[], open: boolean) => void;
  setAccordionOpen: (key: string, open: boolean) => void;
  setManyAccordionOpen: (keys: string[], open: boolean) => void;
  transferAccordionState: (fromKey: string, toKey: string) => void;
  triggerReasoningFold: (open: boolean) => void;
}

let reasoningCommandNonce = 0;

export const useActionFoldingStore = create<ActionFoldingState>((set) => ({
  expanded: {},
  accordions: {},
  reasoningCommand: null,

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

  setAccordionOpen: (key, open) => {
    set((state) => {
      if (Boolean(state.accordions[key]) === open) return state;
      const accordions = { ...state.accordions };
      if (open) accordions[key] = true;
      else delete accordions[key];
      return { accordions };
    });
  },

  setManyAccordionOpen: (keys, open) => {
    if (keys.length === 0) return;
    set((state) => {
      const accordions = { ...state.accordions };
      for (const key of keys) {
        if (open) accordions[key] = true;
        else delete accordions[key];
      }
      return { accordions };
    });
  },

  transferAccordionState: (fromKey, toKey) => {
    if (fromKey === toKey) return;
    set((state) => {
      if (!state.accordions[fromKey]) return state;
      if (state.accordions[toKey]) return state;
      return { accordions: { ...state.accordions, [toKey]: true } };
    });
  },

  triggerReasoningFold: (open) => {
    reasoningCommandNonce += 1;
    set({ reasoningCommand: { open, nonce: reasoningCommandNonce } });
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

export function messageAccordionKey(messageId: string): string {
  return `message:${messageId}`;
}

export function liveAccordionKey(sessionId: string | null | undefined): string {
  return `live:${sessionId ?? ''}`;
}

function timelineDetails(segments: MessageTimelineSegment[]) {
  let finalTextIndex = -1;
  segments.forEach((segment, index) => {
    if (segment.type === 'text' && segment.content.trim()) finalTextIndex = index;
  });
  let reasoning = 0;
  let intermediateText = 0;
  let actions = 0;
  segments.forEach((segment, index) => {
    if (segment.type === 'reasoning') {
      if (segment.content.trim()) reasoning += 1;
    } else if (segment.type === 'action') {
      actions += 1;
    } else if (segment.type === 'text' && segment.content.trim() && index !== finalTextIndex) {
      intermediateText += 1;
    }
  });
  return {
    reasoning,
    intermediateText,
    actions,
    hasDetails: reasoning > 0 || intermediateText > 0 || actions > 0,
  };
}

/** Есть ли у сегментов таймлайна детали harness помимо итогового ответа. */
export function timelineHasHarnessDetails(segments: MessageTimelineSegment[]): boolean {
  return timelineDetails(segments).hasDetails;
}

/** Есть ли у сообщения assistant детали harness, сворачиваемые в аккордеон. */
export function messageHasHarnessDetails(message: Message): boolean {
  if (String(message.role).toLowerCase() === 'user') return false;
  const timeline = message.meta?.timeline ?? [];
  if (timeline.length > 0) return timelineHasHarnessDetails(timeline);
  return Boolean((message.meta?.reasoning ?? '').trim()) || (message.actions?.length ?? 0) > 0;
}

/** Ключи всех аккордеонов деталей harness открытой AI-сессии (история + live). */
export function collectAccordionFoldKeys(
  messages: Message[],
  sessionId?: string | null,
): string[] {
  const keys = new Set<string>();
  for (const message of messages) {
    if (messageHasHarnessDetails(message)) {
      keys.add(messageAccordionKey(message.id));
    }
  }
  if (sessionId !== undefined) keys.add(liveAccordionKey(sessionId));
  return [...keys];
}

export function setAllHarnessActionsOpen(
  messages: Message[],
  liveActions: MessageAction[],
  open: boolean,
  sessionId?: string | null,
) {
  const state = useActionFoldingStore.getState();
  state.setManyOpen(collectActionFoldIds(messages, liveActions), open);
  state.setManyAccordionOpen(collectAccordionFoldKeys(messages, sessionId), open);
  state.triggerReasoningFold(open);
}
