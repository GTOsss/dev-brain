const SESSION_DRAFT_KEY_PREFIX = 'dev-brain:session-draft:';

function draftKey(sessionId: string): string {
  return `${SESSION_DRAFT_KEY_PREFIX}${sessionId}`;
}

export function readSessionDraft(sessionId: string): string {
  try {
    return localStorage.getItem(draftKey(sessionId)) ?? '';
  } catch {
    return '';
  }
}

export function writeSessionDraft(sessionId: string, content: string): void {
  if (!sessionId) return;
  try {
    if (content) localStorage.setItem(draftKey(sessionId), content);
    else localStorage.removeItem(draftKey(sessionId));
  } catch {
    // localStorage может быть переполнен или недоступен — черновик не критичен для работы.
  }
}

export function removeSessionDraft(sessionId: string): void {
  try {
    localStorage.removeItem(draftKey(sessionId));
  } catch {
    // localStorage может быть недоступен
  }
}
