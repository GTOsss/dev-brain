import type { RuntimeReleaseNote } from './types';

export interface ReleaseNoteCommitEntry {
  kind: 'commit';
  id: string;
  title: string;
  descriptionMarkdown: string;
  commitSha: string;
  shortSha: string;
  commitUrl: string;
}

export interface ReleaseNoteTextEntry {
  kind: 'text';
  id: string;
  markdown: string;
}

export type ReleaseNoteEntry = ReleaseNoteCommitEntry | ReleaseNoteTextEntry;

export function normalizeReleaseVersion(value: string | null | undefined): string {
  return String(value ?? '')
    .trim()
    .replace(/^v/i, '');
}

function parseVersionCore(value: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(normalizeReleaseVersion(value));
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareReleaseVersionsAsc(a: string, b: string): number {
  const pa = parseVersionCore(a);
  const pb = parseVersionCore(b);
  if (pa && pb) {
    for (let i = 0; i < 3; i += 1) {
      if (pa[i] !== pb[i]) return pa[i] - pb[i];
    }
    const na = normalizeReleaseVersion(a);
    const nb = normalizeReleaseVersion(b);
    if (na === nb) return 0;
    return na.localeCompare(nb);
  }
  if (pa) return 1;
  if (pb) return -1;
  return String(a ?? '').localeCompare(String(b ?? ''));
}

/** История релизов от старых версий к новым. */
export function sortReleaseNotesAsc(notes: readonly RuntimeReleaseNote[]): RuntimeReleaseNote[] {
  return [...notes].sort((a, b) => compareReleaseVersionsAsc(a.version, b.version));
}

export function findReleaseNoteIndex(
  notes: readonly RuntimeReleaseNote[],
  version: string | null | undefined,
): number {
  const normalized = normalizeReleaseVersion(version);
  if (!normalized) return -1;
  return notes.findIndex((note) => normalizeReleaseVersion(note.version) === normalized);
}

/**
 * Индекс релиза по умолчанию: доступное обновление, иначе активный релиз,
 * иначе последний (самый новый) релиз истории.
 */
export function resolveDefaultReleaseIndex(
  notes: readonly RuntimeReleaseNote[],
  preferredVersions: readonly (string | null | undefined)[],
): number {
  if (notes.length === 0) return -1;
  for (const version of preferredVersions) {
    const index = findReleaseNoteIndex(notes, version);
    if (index >= 0) return index;
  }
  return notes.length - 1;
}

function stripLeadSeparators(value: string): string {
  return value.replace(/^[\s—–\-·:|]+/u, '').trim();
}

function stripTrailingSeparators(value: string): string {
  return value.replace(/[\s—–\-·:|]+$/u, '').trim();
}

function stripWrappingMarkup(value: string): string {
  let text = value.trim();
  for (const marker of ['**', '__', '*', '_', '`']) {
    while (text.startsWith(marker) && text.endsWith(marker) && text.length > marker.length * 2) {
      text = text.slice(marker.length, -marker.length).trim();
    }
  }
  return text;
}

function findCommitLink(head: string): { index: number; length: number; url: string; sha: string } | null {
  const linkRe = /\[[^\]]*\]\(([^)\s]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = linkRe.exec(head)) !== null) {
    const url = match[1];
    const shaMatch = /\/commit\/([0-9a-fA-F]{7,40})(?:[/?#]|$)/.exec(url);
    if (shaMatch && /^https?:\/\//i.test(url)) {
      return { index: match.index, length: match[0].length, url, sha: shaMatch[1] };
    }
  }
  return null;
}

function leadingIndentWidth(value: string): number {
  const match = /^[ \t]*/.exec(value);
  return match ? match[0].length : 0;
}

/** Убирает общий базовый отступ продолжения пункта, сохраняя относительную вложенность. */
function dedentContinuation(lines: readonly string[]): string[] {
  let minIndent = Number.POSITIVE_INFINITY;
  for (const line of lines) {
    if (line.trim() !== '') minIndent = Math.min(minIndent, leadingIndentWidth(line));
  }
  if (!Number.isFinite(minIndent) || minIndent === 0) {
    return lines.map((line) => (line.trim() === '' ? '' : line));
  }
  return lines.map((line) =>
    line.trim() === '' ? '' : line.slice(Math.min(minIndent, leadingIndentWidth(line))),
  );
}

function matchFenceLine(
  line: string,
): { char: string; length: number; rest: string } | null {
  const match = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return null;
  const marker = match[1];
  const rest = match[2];
  if (marker[0] === '`' && rest.includes('`')) return null;
  return { char: marker[0], length: marker.length, rest };
}

function buildEntryFromBullet(
  head: string,
  continuation: string[],
  index: number,
): ReleaseNoteEntry {
  const link = findCommitLink(head);
  const continuationLines = dedentContinuation(continuation);
  const continuationMarkdown = continuationLines
    .join('\n')
    .replace(/^\n+|\n+$/g, '');
  if (!link) {
    const lines = [`- ${head}`, ...continuationLines.map((line) => (line ? `  ${line}` : ''))];
    return {
      kind: 'text',
      id: `entry-${index}`,
      markdown: lines.join('\n'),
    };
  }

  const before = stripTrailingSeparators(head.slice(0, link.index));
  const after = stripLeadSeparators(head.slice(link.index + link.length));
  const beforeTitle = stripWrappingMarkup(before);
  const afterTitle = stripWrappingMarkup(after);
  const title = beforeTitle || afterTitle || link.sha;
  const descriptionParts: string[] = [];
  if (beforeTitle && after) descriptionParts.push(after);
  if (!beforeTitle && !afterTitle && after && after !== title) descriptionParts.push(after);
  if (continuationMarkdown) descriptionParts.push(continuationMarkdown);
  return {
    kind: 'commit',
    id: `entry-${index}`,
    title,
    descriptionMarkdown: descriptionParts.join('\n\n').replace(/^\n+|\n+$/g, ''),
    commitSha: link.sha,
    shortSha: link.sha.slice(0, 7),
    commitUrl: link.url,
  };
}

/**
 * Парсер релизного markdown, пригодный для отредактированного вручную файла:
 * - пункт списка со ссылкой на GitHub-коммит превращается в запись с кликабельным
 *   заголовком и sha для копирования;
 * - пункт без ссылки/с невалидной ссылкой остаётся обычным markdown-текстом;
 * - произвольные блоки/заголовки/абзацы вне списка сохраняются как text-записи.
 */
export function parseReleaseMarkdown(markdown: string): ReleaseNoteEntry[] {
  const lines = String(markdown ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n');

  let start = 0;
  while (start < lines.length && !lines[start].trim()) start += 1;
  if (start < lines.length) {
    const first = lines[start].trim();
    if (
      /^#\s+/.test(first) &&
      (/\d+\.\d+\.\d+/.test(first) || /\d{4}-\d{2}-\d{2}/.test(first))
    ) {
      start += 1;
      while (start < lines.length && !lines[start].trim()) start += 1;
    }
  }

  const entries: ReleaseNoteEntry[] = [];
  let textBuffer: string[] = [];

  const flushText = () => {
    const chunk = textBuffer.join('\n').trim();
    textBuffer = [];
    if (chunk) {
      entries.push({ kind: 'text', id: `entry-${entries.length}`, markdown: chunk });
    }
  };

  let i = start;
  let openFence: { char: string; length: number } | null = null;
  while (i < lines.length) {
    const line = lines[i];
    const fence = matchFenceLine(line);
    if (openFence) {
      textBuffer.push(line);
      if (
        fence &&
        fence.char === openFence.char &&
        fence.length >= openFence.length &&
        fence.rest.trim() === ''
      ) {
        openFence = null;
      }
      i += 1;
      continue;
    }
    if (fence) {
      openFence = { char: fence.char, length: fence.length };
      textBuffer.push(line);
      i += 1;
      continue;
    }
    if (line === line.trimStart() && /^[-*+]\s+/.test(line)) {
      flushText();
      const head = line.replace(/^[-*+]\s+/, '');
      const continuation: string[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const next = lines[j];
        if (next.trim() === '') {
          let k = j + 1;
          while (k < lines.length && lines[k].trim() === '') k += 1;
          if (k < lines.length && /^\s+\S/.test(lines[k])) {
            continuation.push('');
            j += 1;
            continue;
          }
          break;
        }
        if (/^\s+\S/.test(next)) {
          continuation.push(next);
          j += 1;
          continue;
        }
        break;
      }
      entries.push(buildEntryFromBullet(head, continuation, entries.length));
      i = j;
      continue;
    }
    textBuffer.push(line);
    i += 1;
  }
  flushText();
  return entries;
}
