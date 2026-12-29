/**
 * PostgreSQL не допускает символ NUL (\u0000) в text и jsonb:
 * `unsupported Unicode escape sequence: \u0000 cannot be converted to text`.
 * Вывод shell-инструментов и ответы harness могут содержать NUL (например,
 * после чтения бинарного файла), поэтому очищаем строки перед сохранением.
 */
export function stripNullChars(value: string): string {
  return value.includes('\u0000') ? value.replace(/\u0000/g, '') : value;
}

export function sanitizeForStorage<T>(value: T): T {
  if (typeof value === 'string') return stripNullChars(value) as T;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForStorage(item)) as T;
  }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[stripNullChars(key)] = sanitizeForStorage(item);
    }
    return result as T;
  }
  return value;
}
