/**
 * Чистое отображаемое имя раздела/файла спецификации:
 * без `.md`, ведущей нумерации (`8-`, `8-4-`) и дефисов/подчёркиваний.
 */
export function formatSpecDisplayName(rawName: string): string {
  return rawName
    .replace(/\.md$/i, '')
    .replace(/^\s*\d+(?:[._-]\d+)*[._\s-]+/, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatSpecPath(relativePath: string): string {
  return relativePath
    .split('/')
    .map((part) => formatSpecDisplayName(part) || part)
    .join(' / ');
}

/** Чип вставленного в чат пути спецификации (файл или каталог). */
export interface SpecPathChip {
  /** Исходный токен `/.spec/...` без пробелов. */
  token: string;
  /** Путь внутри `.spec/` (`<раздел>/<файл>.md` или `<раздел>`). */
  relativePath: string;
  /** Чистое имя файла или каталога для показа на чипе. */
  label: string;
  /** Чистое имя раздела (родительского каталога) для файла; `null` у каталога/корня. */
  directoryLabel: string | null;
  isDirectory: boolean;
}

export type SpecSegment =
  | { type: 'text'; text: string; start: number; end: number }
  | {
      type: 'chip';
      chip: SpecPathChip;
      token: string;
      start: number;
      end: number;
    };

/**
 * Токен `/.spec/...` в любом месте строки. Для файлов останавливаемся на `.md`,
 * чтобы текст, набранный сразу после чипа без пробела, не «приклеивался» к пути.
 */
const SPEC_TOKEN_RE_SOURCE = String.raw`\/\.spec\/(?:[^\s]*?\.md|[^\s]+)`;

export function toSpecPathChip(token: string): SpecPathChip {
  const relativePath = token.replace(/^\/\.spec\//, '');
  const segments = relativePath.split('/').filter(Boolean);
  const last = segments[segments.length - 1] ?? relativePath;
  const parentSegments = segments.slice(0, -1);
  const isDirectory = !/\.md$/i.test(last);
  const directoryLabel = parentSegments.length
    ? parentSegments
        .map((part) => formatSpecDisplayName(part) || part)
        .join(' / ')
    : null;
  return {
    token,
    relativePath,
    label: formatSpecDisplayName(last) || last,
    directoryLabel,
    isDirectory,
  };
}

/**
 * Разбивает текст черновика/сообщения на обычные фрагменты и чипы `/.spec/...`
 * в любом месте строки (текст до, между и после чипов).
 */
export function splitSpecSegments(value: string): SpecSegment[] {
  const segments: SpecSegment[] = [];
  const tokenRe = new RegExp(SPEC_TOKEN_RE_SOURCE, 'g');
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(value))) {
    const token = match[0];
    const start = match.index;
    const end = start + token.length;
    if (start > lastIndex) {
      segments.push({
        type: 'text',
        text: value.slice(lastIndex, start),
        start: lastIndex,
        end: start,
      });
    }
    segments.push({
      type: 'chip',
      chip: toSpecPathChip(token),
      token,
      start,
      end,
    });
    lastIndex = end;
  }
  if (lastIndex < value.length) {
    segments.push({
      type: 'text',
      text: value.slice(lastIndex),
      start: lastIndex,
      end: value.length,
    });
  }
  return segments;
}

/** Пути внутри `.spec/` для всех чипов в тексте в порядке следования. */
export function extractSpecRelativePaths(value: string): string[] {
  return splitSpecSegments(value)
    .filter((segment): segment is Extract<SpecSegment, { type: 'chip' }> => segment.type === 'chip')
    .map((segment) => segment.chip.relativePath);
}

export interface SpecTokenEdit {
  value: string;
  caret: number;
}

/**
 * Вставляет токен `/.spec/...` в позицию курсора, добавляя пробелы-разделители,
 * чтобы чип не склеивался с соседним текстом/чипом.
 */
export function insertSpecTokenAt(
  value: string,
  offset: number,
  token: string,
): SpecTokenEdit {
  const pos = Math.max(0, Math.min(offset, value.length));
  const before = pos > 0 ? value[pos - 1] : '';
  const after = pos < value.length ? value[pos] : '';
  const needBefore =
    Boolean(before) && !/\s/.test(before) && !/[(\[{]/.test(before);
  const needAfter =
    !after || (!/\s/.test(after) && !/[)\]}.,;:!?]/.test(after));
  const inserted = `${needBefore ? ' ' : ''}${token}${needAfter ? ' ' : ''}`;
  return {
    value: value.slice(0, pos) + inserted + value.slice(pos),
    caret: pos + inserted.length,
  };
}

/**
 * Убирает все вхождения токена `/.spec/...` из текста (с одним соседним пробелом,
 * чтобы не оставалось двойных пробелов) и корректирует позицию курсора.
 */
export function removeSpecTokenOccurrences(
  value: string,
  caret: number,
  token: string,
): SpecTokenEdit & { removed: boolean } {
  let next = value;
  let nextCaret = Math.max(0, Math.min(caret, value.length));
  let removed = false;
  for (;;) {
    const segment = splitSpecSegments(next).find(
      (item) => item.type === 'chip' && item.chip.token === token,
    );
    if (!segment) break;
    removed = true;
    let start = segment.start;
    let end = segment.end;
    if (next[end] === ' ') {
      end += 1;
    } else if (start > 0 && next[start - 1] === ' ') {
      start -= 1;
    }
    next = next.slice(0, start) + next.slice(end);
    if (nextCaret >= end) nextCaret -= end - start;
    else if (nextCaret > start) nextCaret = start;
  }
  return {
    value: next,
    caret: Math.max(0, Math.min(nextCaret, next.length)),
    removed,
  };
}
