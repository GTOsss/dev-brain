import { useWorkspaceStore } from '@/modules/workspace/store';
import { requestSessionContentFocus } from './sessionFocus';
import { useSessionsStore } from './store';

/**
 * Открывает AI-сессию из любого места UI: выбирает её, переключает панель на
 * AI-сессии и переводит фокус в содержимое чата.
 */
export function openSessionById(sessionId: string): void {
  if (!sessionId) return;
  void useSessionsStore.getState().select(sessionId);
  const workspace = useWorkspaceStore.getState();
  workspace.setPanel('ai');
  requestSessionContentFocus(sessionId);
}
