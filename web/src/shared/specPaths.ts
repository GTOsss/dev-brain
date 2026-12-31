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

export type RefTokenKind = 'spec' | 'task';

/** Чип вставленного в чат пути спецификации или файла задачи. */
export interface SpecPathChip {
  /** Тип чипа: спецификация (`.spec/...`) или задача (`.task-manager/...`). */
  kind: RefTokenKind;
  /** Исходный токен `/.spec/...` / `/.task-manager/...` без пробелов. */
  token: string;
  /** Для `.spec/` — путь внутри `.spec/`; для задачи — путь `.task-manager/<id>.md` (легаси `{todo,done}`). */
  relativePath: string;
  /** Чистое имя файла или каталога для показа на чипе. */
  label: string;
  /** Чистое имя раздела (родительского каталога) для файла; `null` у каталога/корня. */
  directoryLabel: string | null;
  isDirectory: boolean;
}

/** ID задачи (`t-...`) из чипа `.task-manager/.../<id>.md`, не зависящий от пути/статуса. */
export function taskIdFromChip(chip: SpecPathChip): string | null {
  if (chip.kind !== 'task') return null;
  const segments = chip.relativePath.split('/').filter(Boolean);
  const fileName = segments[segments.length - 1] ?? chip.relativePath;
  const id = fileName.replace(/\.md$/i, '').trim();
  return id || null;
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
 * Токен `/.spec/...` или `/.task-manager/...` в любом месте строки. Для файлов
 * спецификации останавливаемся на `.md`, чтобы текст, набранный сразу после чипа
 * без пробела, не «приклеивался» к пути.
 */
const SPEC_TOKEN_PART = String.raw`\/\.spec\/(?:[^\s]*?\.md|[^\s]+)`;
const TASK_TOKEN_PART = String.raw`\/\.task-manager\/[^\s]+?\.md`;
const SPEC_TOKEN_RE_SOURCE = `(?:${SPEC_TOKEN_PART})|(?:${TASK_TOKEN_PART})`;

/** Преобразует ссылку из `insertRequest` в полный токен композера. */
export function normalizeRefToken(ref: string): string {
  return ref.startsWith('/.') ? ref : `/.spec/${ref}`;
}

export function toSpecPathChip(token: string): SpecPathChip {
  if (token.startsWith('/.task-manager/')) {
    const relativePath = token.replace(/^\/+/, '');
    const segments = relativePath.split('/').filter(Boolean);
    const fileName = segments[segments.length - 1] ?? relativePath;
    const id = fileName.replace(/\.md$/i, '');
    const status = segments.length >= 3 ? segments[1] : '';
    return {
      kind: 'task',
      token,
      relativePath,
      label: id || fileName,
      directoryLabel: status || null,
      isDirectory: false,
    };
  }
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
    kind: 'spec',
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

/** Пути внутри `.spec/` для всех чипов спецификации в тексте в порядке следования. */
export function extractSpecRelativePaths(value: string): string[] {
  return splitSpecSegments(value)
    .filter(
      (segment): segment is Extract<SpecSegment, { type: 'chip' }> =>
        segment.type === 'chip' && segment.chip.kind === 'spec',
    )
    .map((segment) => segment.chip.relativePath);
}

/** Пути `.task-manager/...` для всех чипов задач в тексте в порядке следования. */
export function extractTaskRelativePaths(value: string): string[] {
  return splitSpecSegments(value)
    .filter(
      (segment): segment is Extract<SpecSegment, { type: 'chip' }> =>
        segment.type === 'chip' && segment.chip.kind === 'task',
    )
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
