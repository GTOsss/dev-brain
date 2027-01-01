import type { Session } from '@/shared/types';
import { describeSession } from './sessionPresentation';
import type { AiSessionsViewMode } from './view';

export interface SessionAttentionContext {
  activeSessionId: string | null;
  pending: boolean;
  busySessionIds: Record<string, boolean>;
}

/** Идёт ли сейчас выполнение этой сессии (спиннер и «требует внимания»). */
export function isSessionBusyNow(
  sessionId: string,
  context: SessionAttentionContext,
): boolean {
  return (
    context.busySessionIds[sessionId] === true ||
    (sessionId === context.activeSessionId && context.pending)
  );
}

/**
 * Требует ли сессия внимания пользователя: непрочитанная, выполняющаяся сейчас
 * или с активной/потерянной отдельной веткой (worktree). Вмерженная ветка сама
 * по себе внимания не требует.
 */
export function sessionNeedsAttention(
  session: Session,
  context: SessionAttentionContext,
): boolean {
  const presentation = describeSession(session);
  return (
    presentation.unread ||
    isSessionBusyNow(session.id, context) ||
    presentation.worktreeActive ||
    presentation.worktreeMissing
  );
}

export function filterSessionsByView(
  sessions: Session[],
  view: AiSessionsViewMode,
  context: SessionAttentionContext,
): Session[] {
  if (view === 'all') return sessions;
  return sessions.filter((session) => {
    const attention = sessionNeedsAttention(session, context);
    return view === 'attention' ? attention : !attention;
  });
}
