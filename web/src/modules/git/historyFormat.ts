function parseDate(value: string): Date | null {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Короткая дата коммита для списка: ДД.ММ (или ДД.ММ.ГГ для других лет). */
export function formatGitCommitDate(value: string): string {
  const date = parseDate(value);
  if (!date) return value;
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    ...(sameYear ? {} : { year: '2-digit' as const }),
  });
}

/** Полная дата и время коммита для области деталей. */
export function formatGitCommitDateTime(value: string): string {
  const date = parseDate(value);
  if (!date) return value;
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
