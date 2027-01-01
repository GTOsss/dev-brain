import type { SessionAttachmentMeta } from '../../shared/types';

const SESSION_DRAFT_KEY_PREFIX = 'dev-brain:session-draft:';
const SESSION_DRAFT_ATTACHMENTS_KEY_PREFIX = 'dev-brain:session-draft-attachments:';

const listeners = new Set<() => void>();
let version = 0;

function draftKey(sessionId: string): string {
  return `${SESSION_DRAFT_KEY_PREFIX}${sessionId}`;
}

function draftAttachmentsKey(sessionId: string): string {
  return `${SESSION_DRAFT_ATTACHMENTS_KEY_PREFIX}${sessionId}`;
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

function normalizeAttachmentMeta(value: unknown): SessionAttachmentMeta | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id : '';
  const name = typeof raw.name === 'string' ? raw.name : '';
  const mime = typeof raw.mime === 'string' ? raw.mime : '';
  const size = typeof raw.size === 'number' && Number.isFinite(raw.size) ? raw.size : 0;
  const kind = raw.kind;
  if (!id || !name || size <= 0) return null;
  if (kind !== 'image' && kind !== 'pdf' && kind !== 'text' && kind !== 'file') return null;
  return { id, name, mime, size, kind };
}

/** Неотправленные вложения черновика сессии (только успешно загруженные на сервер). */
export function readSessionDraftAttachments(sessionId: string): SessionAttachmentMeta[] {
  if (!sessionId) return [];
  try {
    const raw = localStorage.getItem(draftAttachmentsKey(sessionId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const result: SessionAttachmentMeta[] = [];
    for (const item of parsed) {
      const meta = normalizeAttachmentMeta(item);
      if (meta) result.push(meta);
    }
    return result;
  } catch {
    return [];
  }
}

export function writeSessionDraftAttachments(
  sessionId: string,
  attachments: SessionAttachmentMeta[],
): void {
  if (!sessionId) return;
  try {
    const key = draftAttachmentsKey(sessionId);
    const previous = localStorage.getItem(key) ?? '';
    const normalized = attachments
      .map((item) => normalizeAttachmentMeta(item))
      .filter((item): item is SessionAttachmentMeta => Boolean(item));
    if (normalized.length > 0) {
      const serialized = JSON.stringify(normalized);
      if (previous === serialized) return;
      localStorage.setItem(key, serialized);
    } else {
      if (previous === '') return;
      localStorage.removeItem(key);
    }
    emitChange();
  } catch {
    // localStorage может быть переполнен или недоступен — черновик не критичен для работы.
  }
}

export function removeSessionDraftAttachments(sessionId: string): void {
  if (!sessionId) return;
  try {
    const key = draftAttachmentsKey(sessionId);
    if (localStorage.getItem(key) === null) return;
    localStorage.removeItem(key);
    emitChange();
  } catch {
    // localStorage может быть недоступен
  }
}

/** Есть ли у сессии непустой черновик (текст или вложения; пробельный текст считается пустым). */
export function hasSessionDraft(sessionId: string): boolean {
  return (
    readSessionDraft(sessionId).trim().length > 0 ||
    readSessionDraftAttachments(sessionId).length > 0
  );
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

/** Удаляет черновик сессии вместе с черновиком вложений. */
export function removeSessionDraft(sessionId: string): void {
  if (!sessionId) return;
  try {
    let changed = false;
    for (const key of [draftKey(sessionId), draftAttachmentsKey(sessionId)]) {
      if (localStorage.getItem(key) === null) continue;
      localStorage.removeItem(key);
      changed = true;
    }
    if (changed) emitChange();
  } catch {
    // localStorage может быть недоступен
  }
}
