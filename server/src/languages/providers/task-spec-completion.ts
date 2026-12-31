/**
 * Автодополнение путей `.spec/` в YAML-frontmatter файлов задач `.task-manager/`.
 * Поддерживает скаляр `spec: <путь>`, inline-массив `spec: [<путь>, ...]`
 * и блочный список `spec:\n  - <путь>`.
 */

import { promises as fs } from 'fs';
import * as path from 'path';
import { CompletionItemKind } from 'vscode-languageserver-protocol';
import type { CompletionItem, Position, Range } from 'vscode-languageserver-protocol';

export interface TaskSpecCompletionContext {
  /** Диапазон текста текущего значения `spec`, который заменяется при принятии подсказки. */
  range: Range;
  /** Уже набранная часть значения (для фильтрации). */
  prefix: string;
  /** Префикс вставки (например пробел, если курсор стоит сразу после `spec:`). */
  insertPrefix: string;
}

export interface TaskSpecCompletionEntry {
  relativePath: string;
  kind: 'section' | 'file';
}

function compareNaturalNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

/** Является ли файл задачей из `.task-manager/<id>.md` или легаси `.task-manager/{todo,done}/<id>.md`. */
export function isTaskFilePath(projectPath: string, filePath: string): boolean {
  const relative = path.relative(path.resolve(projectPath), path.resolve(filePath));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return false;
  const normalized = relative.split(path.sep).join('/');
  return /^\.task-manager\/(?:(?:todo|done)\/[^/]+|[^/]+)\.md$/i.test(normalized);
}

/** Разделы и `.md`-файлы `.spec/` в формате путей для поля `spec`. */
export async function collectTaskSpecPaths(
  projectPath: string,
): Promise<TaskSpecCompletionEntry[]> {
  const specRoot = path.join(path.resolve(projectPath), '.spec');
  let rootEntries;
  try {
    rootEntries = await fs.readdir(specRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const sections = rootEntries
    .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
    .sort((a, b) => compareNaturalNames(a.name, b.name));
  const result: TaskSpecCompletionEntry[] = [];
  for (const section of sections) {
    result.push({ relativePath: section.name, kind: 'section' });
    let sectionEntries;
    try {
      sectionEntries = await fs.readdir(path.join(specRoot, section.name), {
        withFileTypes: true,
      });
    } catch {
      continue;
    }
    const files = sectionEntries
      .filter(
        (entry) =>
          entry.isFile() &&
          !entry.isSymbolicLink() &&
          entry.name.toLowerCase().endsWith('.md'),
      )
      .sort((a, b) => compareNaturalNames(a.name, b.name));
    for (const file of files) {
      result.push({ relativePath: `${section.name}/${file.name}`, kind: 'file' });
    }
  }
  return result;
}

function trimmedLineEnd(line: string): number {
  let end = line.length;
  while (end > 0 && (line[end - 1] === ' ' || line[end - 1] === '\t')) end -= 1;
  return end;
}

function makeRange(line: number, start: number, end: number): Range {
  return {
    start: { line, character: start },
    end: { line, character: Math.max(start, end) },
  };
}

function findOwningTopLevelKey(lines: string[], lineIndex: number): string | null {
  for (let index = lineIndex - 1; index >= 1; index -= 1) {
    const line = lines[index];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (/^[ \t]/.test(line)) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_-]*)[ \t]*:/.exec(line);
    return match ? match[1] : null;
  }
  return null;
}

function findLastUnquotedBrackets(
  text: string,
  start: number,
  end: number,
): { lastOpen: number; lastClose: number } {
  let quote: '"' | "'" | null = null;
  let lastOpen = -1;
  let lastClose = -1;
  for (let index = start; index < end; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === '\\' && quote === '"') {
        index += 1;
        continue;
      }
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '[') lastOpen = index;
    else if (char === ']') lastClose = index;
  }
  return { lastOpen, lastClose };
}

function findLastUnquotedComma(text: string, start: number, end: number): number {
  let quote: '"' | "'" | null = null;
  let lastComma = -1;
  for (let index = start; index < end; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === '\\' && quote === '"') {
        index += 1;
        continue;
      }
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === ',') lastComma = index;
  }
  return lastComma;
}

function findArraySegmentEnd(text: string, start: number, fromCharacter: number): number {
  let quote: '"' | "'" | null = null;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === '\\' && quote === '"') {
        index += 1;
        continue;
      }
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (index >= fromCharacter && (char === ',' || char === ']')) return index;
  }
  return text.length;
}

function buildInlineArrayContext(
  line: string,
  lineNumber: number,
  colon: number,
  character: number,
  lastOpen: number,
): TaskSpecCompletionContext {
  const lastComma = findLastUnquotedComma(line, lastOpen + 1, character);
  const segmentBoundary = lastComma >= 0 ? lastComma : lastOpen;
  const segmentEnd = findArraySegmentEnd(line, lastOpen + 1, character);
  let valueStart = segmentBoundary + 1;
  while (valueStart < segmentEnd && (line[valueStart] === ' ' || line[valueStart] === '\t')) {
    valueStart += 1;
  }
  let segmentValueEnd = segmentEnd;
  while (
    segmentValueEnd > valueStart &&
    (line[segmentValueEnd - 1] === ' ' || line[segmentValueEnd - 1] === '\t')
  ) {
    segmentValueEnd -= 1;
  }

  let tokenStart = valueStart;
  let tokenEnd = segmentValueEnd;
  if (
    tokenStart < tokenEnd &&
    (line[tokenStart] === '"' || line[tokenStart] === "'") &&
    character > tokenStart
  ) {
    const quote = line[tokenStart];
    tokenStart += 1;
    if (tokenEnd > tokenStart && line[tokenEnd - 1] === quote) tokenEnd -= 1;
  }

  const rangeStart = character < tokenStart ? Math.max(colon + 1, character) : tokenStart;
  const rangeEnd = Math.max(rangeStart, tokenEnd);
  const prefix =
    character >= tokenStart ? line.slice(tokenStart, Math.min(character, rangeEnd)) : '';
  return {
    range: makeRange(lineNumber, rangeStart, rangeEnd),
    prefix,
    insertPrefix: '',
  };
}

function buildScalarContext(
  line: string,
  lineNumber: number,
  colon: number,
  character: number,
): TaskSpecCompletionContext {
  const lineEnd = trimmedLineEnd(line);
  let valueStart = colon + 1;
  while (valueStart < lineEnd && (line[valueStart] === ' ' || line[valueStart] === '\t')) {
    valueStart += 1;
  }

  if (character < valueStart) {
    return {
      range: makeRange(lineNumber, Math.max(colon + 1, character), lineEnd),
      prefix: '',
      insertPrefix: ' ',
    };
  }

  let tokenStart = valueStart;
  let tokenEnd = lineEnd;
  if (
    tokenStart < tokenEnd &&
    (line[tokenStart] === '"' || line[tokenStart] === "'") &&
    character > tokenStart
  ) {
    const quote = line[tokenStart];
    tokenStart += 1;
    if (tokenEnd > tokenStart && line[tokenEnd - 1] === quote) tokenEnd -= 1;
  }

  // Пустой inline-массив `[]` считаем пустым значением: подсказки заменяют его целиком.
  const rawValue = line.slice(tokenStart, tokenEnd).trim();
  if (rawValue === '[]') {
    return {
      range: makeRange(lineNumber, tokenStart, tokenEnd),
      prefix: '',
      insertPrefix: tokenStart === colon + 1 ? ' ' : '',
    };
  }

  const insertPrefix =
    character === tokenStart && tokenStart === colon + 1 ? ' ' : '';
  const prefix = line.slice(tokenStart, Math.min(character, tokenEnd));
  return {
    range: makeRange(lineNumber, tokenStart, tokenEnd),
    prefix,
    insertPrefix,
  };
}

/**
 * Определяет, находится ли курсор в поле `spec` frontmatter файла задачи,
 * и возвращает диапазон замены для подсказок путей `.spec/`.
 */
export function getTaskSpecCompletionContext(
  text: string,
  position: Position,
): TaskSpecCompletionContext | null {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines[0]?.trim() !== '---') return null;
  let closingIndex = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].trim() === '---') {
      closingIndex = index;
      break;
    }
  }
  if (closingIndex < 0) return null;
  const lineNumber = position.line;
  if (lineNumber <= 0 || lineNumber >= closingIndex) return null;

  const line = lines[lineNumber] ?? '';
  const character = Math.max(0, Math.min(position.character, line.length));

  const keyMatch = /^([A-Za-z_][A-Za-z0-9_-]*)[ \t]*:/.exec(line);
  if (keyMatch && keyMatch[1] === 'spec') {
    const colon = line.indexOf(':', keyMatch[1].length);
    if (character <= colon) return null;
    const { lastOpen, lastClose } = findLastUnquotedBrackets(line, colon + 1, character);
    if (lastOpen > lastClose) {
      return buildInlineArrayContext(line, lineNumber, colon, character, lastOpen);
    }
    return buildScalarContext(line, lineNumber, colon, character);
  }

  const itemMatch = /^([ \t]+)([-*])([ \t]+)/.exec(line);
  if (!itemMatch) return null;
  const markerEnd = itemMatch[1].length + 1;
  if (character <= markerEnd) return null;
  if (findOwningTopLevelKey(lines, lineNumber) !== 'spec') return null;

  const valueStart = itemMatch[0].length;
  if (character < valueStart) {
    return {
      range: makeRange(lineNumber, character, Math.max(trimmedLineEnd(line), character)),
      prefix: '',
      insertPrefix: '',
    };
  }

  const lineEnd = trimmedLineEnd(line);
  let tokenStart = valueStart;
  let tokenEnd = Math.max(lineEnd, tokenStart);
  if (
    tokenStart < tokenEnd &&
    (line[tokenStart] === '"' || line[tokenStart] === "'") &&
    character > tokenStart
  ) {
    const quote = line[tokenStart];
    tokenStart += 1;
    if (tokenEnd > tokenStart && line[tokenEnd - 1] === quote) tokenEnd -= 1;
  }

  const prefix = line.slice(tokenStart, Math.min(character, tokenEnd));
  return {
    range: makeRange(lineNumber, tokenStart, tokenEnd),
    prefix,
    insertPrefix: '',
  };
}

/** Собирает LSP-элементы автодополнения путей `.spec/` для найденного контекста. */
export function buildTaskSpecCompletionItems(
  entries: TaskSpecCompletionEntry[],
  context: TaskSpecCompletionContext,
): CompletionItem[] {
  return entries.map((entry, index) => ({
    label: entry.relativePath,
    kind: entry.kind === 'section' ? CompletionItemKind.Folder : CompletionItemKind.File,
    detail: entry.kind === 'section' ? 'Раздел спецификации' : 'Файл спецификации',
    filterText: entry.relativePath,
    sortText: `${entry.kind === 'section' ? '0' : '1'}_${String(index).padStart(4, '0')}`,
    textEdit: {
      range: context.range,
      newText: `${context.insertPrefix}${entry.relativePath}`,
    },
  }));
}
