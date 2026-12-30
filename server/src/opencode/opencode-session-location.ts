import * as path from 'path';

/**
 * Нормализует каталог для сравнения путей OpenCode-сессии и прогона.
 * На Windows пути регистронезависимы и могут приходить с разными слэшами.
 */
export function normalizeSessionDirectory(directory: string | null | undefined): string | null {
  const value = (directory ?? '').trim();
  if (!value) return null;
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Проверяет, указывают ли два пути на один и тот же рабочий каталог. */
export function isSameSessionDirectory(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const a = normalizeSessionDirectory(left);
  const b = normalizeSessionDirectory(right);
  return Boolean(a && b && a === b);
}

/**
 * Достаёт фактический каталог сессии (`location.directory`) из ответа
 * OpenCode `GET/POST /api/session` (с обёрткой `{ data }` или без неё).
 */
export function extractOpencodeSessionDirectory(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  const data =
    record.data && typeof record.data === 'object'
      ? (record.data as Record<string, unknown>)
      : record;
  const location =
    data.location && typeof data.location === 'object'
      ? (data.location as Record<string, unknown>)
      : null;
  const directory = location?.directory ?? data.directory;
  return typeof directory === 'string' && directory.trim() ? directory : null;
}
