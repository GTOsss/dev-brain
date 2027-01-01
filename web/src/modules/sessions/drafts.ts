const SESSION_DRAFT_KEY_PREFIX = 'dev-brain:session-draft:';

const listeners = new Set<() => void>();
let version = 0;

function draftKey(sessionId: string): string {
  return `${SESSION_DRAFT_KEY_PREFIX}${sessionId}`;
}

function emitChange(): void {
  version += 1;
  for (const listener of listeners) listener();
}

/** Подписка на изменение черновиков любой сессии (для реактивности списка сессий). */
export function subscribeSessionDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Версия состояния черновиков — меняется при записи/удалении любого черновика. */
export function getSessionDraftsVersion(): number {
  return version;
}

export function readSessionDraft(sessionId: string): string {
  try {
    return localStorage.getItem(draftKey(sessionId)) ?? '';
  } catch {
    return '';
  }
}

/** Есть ли у сессии непустой черновик (черновик только из пробелов считается пустым). */
export function hasSessionDraft(sessionId: string): boolean {
  return readSessionDraft(sessionId).trim().length > 0;
}

export function writeSessionDraft(sessionId: string, content: string): void {
  if (!sessionId) return;
  try {
    const key = draftKey(sessionId);
    const previous = localStorage.getItem(key) ?? '';
    if (content) {
      if (previous === content) return;
      localStorage.setItem(key, content);
    } else {
      if (previous === '') return;
      localStorage.removeItem(key);
    }
    emitChange();
  } catch {
    // localStorage может быть переполнен или недоступен — черновик не критичен для работы.
  }
}

export function removeSessionDraft(sessionId: string): void {
  if (!sessionId) return;
  try {
    const key = draftKey(sessionId);
    if (localStorage.getItem(key) === null) return;
    localStorage.removeItem(key);
    emitChange();
  } catch {
    // localStorage может быть недоступен
  }
}
