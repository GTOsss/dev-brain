/**
 * Чистая модель трёхстороннего diff для merge-конфликта worktree.
 *
 * Строит выровненные по общим участкам чанки `base ↔ ours ↔ theirs ↔ result`
 * (строки, статусы строк, слово-уровневые фрагменты) и точные диапазоны
 * конфликтных блоков в каждой колонке. Не зависит от Monaco/DOM — используется
 * в `WorktreeConflictPanes` и покрывается unit-тестами.
 */

export type ConflictDiffSide = 'base' | 'ours' | 'theirs' | 'result';

export type ConflictDiffLineStatus =
  | 'unchanged'
  | 'added'
  | 'modified'
  | 'removed'
  | 'conflict';

export type ConflictWordKind = 'added' | 'removed' | 'changed';

export interface ConflictWordSegment {
  /** Начало фрагмента в строке (0-based, в символах). */
  start: number;
  /** Конец фрагмента (exclusive). */
  end: number;
  kind: ConflictWordKind;
}

export interface ConflictDiffLine {
  /** 0-based номер строки в модели соответствующей колонки. */
  lineNumber: number;
  text: string;
  status: ConflictDiffLineStatus;
  words?: ConflictWordSegment[];
  blockIndex?: number;
}

export interface ConflictSideSlice {
  /** 0-based начало (включительно). */
  startLine: number;
  /** 0-based конец (исключительно). */
  endLine: number;
  /**
   * Статусы строк для изменённых чанков. Для `unchanged`-чанков пуст:
   * строки одинаковы во всех колонках и рисуются из моделей как есть.
   */
  lines: ConflictDiffLine[];
}

export interface ConflictDiffChunk {
  id: string;
  kind: 'unchanged' | 'change' | 'conflict';
  base: ConflictSideSlice;
  ours: ConflictSideSlice;
  theirs: ConflictSideSlice;
  result: ConflictSideSlice;
  changedSides: ConflictDiffSide[];
  blockIndices: number[];
}

export interface ConflictLineRange {
  /** 0-based начало (включительно). */
  startLine: number;
  /** 0-based конец (исключительно). */
  endLine: number;
}

export interface ConflictBlockLike {
  index?: number;
  /** 1-based строка начала блока в `result` (как в `parseConflictBlocks`). */
  startLine?: number;
  /** 1-based строка конца блока в `result` (включительно). */
  endLine?: number;
  ours?: string;
  theirs?: string;
  base?: string;
}

export interface ConflictBlockRange {
  index: number;
  chunkId: string | null;
  result: ConflictLineRange;
  ours: ConflictLineRange;
  theirs: ConflictLineRange;
  base: ConflictLineRange;
}

export interface ConflictDiffModel {
  chunks: ConflictDiffChunk[];
  blocks: ConflictBlockRange[];
  stats: {
    changes: number;
    conflicts: number;
    unchangedLines: number;
    diffTruncated: boolean;
  };
}

export interface ConflictLineHunk {
  side: 'ours' | 'theirs' | 'result';
  baseStart: number;
  baseEnd: number;
  sideStart: number;
  sideEnd: number;
}

export interface ConflictDiffStatic {
  baseLines: string[];
  oursLines: string[];
  theirsLines: string[];
  oursHunks: ConflictLineHunk[];
  theirsHunks: ConflictLineHunk[];
  diffTruncated: boolean;
}

type DiffOp = 'equal' | 'delete' | 'insert';

const MAX_LINE_DIFF_D = 1500;
const MAX_WORD_DIFF_D = 300;
const MAX_WORD_DIFF_LINE_LENGTH = 4000;

/**
 * Разбивает текст на строки так же, как нумерует строки Monaco:
 * завершающий перевод строки не создаёт отдельную «фантомную» строку в diff,
 * `\r` в CRLF отбрасывается, пустой текст — ноль строк.
 */
export function splitConflictLines(text: string | null | undefined): string[] {
  const value = text ?? '';
  if (!value) return [];
  const parts = value.split('\n');
  if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
  return parts.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

/**
 * Myers O(ND) с ограничением `maxD`. Возвращает null, если дистанция больше
 * лимита — вызывающий код деградирует к одному заменяющему хунку.
 */
function myersOps<T>(a: T[], b: T[], maxD: number): DiffOp[] | null {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  if (n === 0) return new Array<DiffOp>(m).fill('insert');
  if (m === 0) return new Array<DiffOp>(n).fill('delete');
  const max = n + m;
  const limit = Math.min(max, maxD);
  const offset = limit + 1;
  const size = 2 * limit + 3;
  const v = new Int32Array(size);
  const trace: Int32Array[] = [];
  let foundD = -1;

  for (let d = 0; d <= limit; d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    if (foundD >= 0) break;
  }
  if (foundD < 0) return null;

  const ops: DiffOp[] = [];
  let x = n;
  let y = m;
  for (let d = foundD; d >= 0; d -= 1) {
    const prev = trace[d]!;
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && prev[offset + k - 1] < prev[offset + k + 1])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prev[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push('equal');
      x -= 1;
      y -= 1;
    }
    if (d > 0) {
      if (x === prevX) {
        ops.push('insert');
        y -= 1;
      } else {
        ops.push('delete');
        x -= 1;
      }
    }
  }
  ops.reverse();
  return ops;
}

interface HunkDiffResult {
  hunks: ConflictLineHunk[];
  truncated: boolean;
}

function diffLineHunks(
  baseLines: string[],
  sideLines: string[],
  side: 'ours' | 'theirs' | 'result',
  maxD = MAX_LINE_DIFF_D,
): HunkDiffResult {
  const baseLen = baseLines.length;
  const sideLen = sideLines.length;
  if (baseLen === 0 && sideLen === 0) return { hunks: [], truncated: false };

  // Отрезаем общий префикс и суффикс, чтобы Myers работал только по дельте.
  let prefix = 0;
  const minLen = Math.min(baseLen, sideLen);
  while (prefix < minLen && baseLines[prefix] === sideLines[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < baseLen - prefix &&
    suffix < sideLen - prefix &&
    baseLines[baseLen - 1 - suffix] === sideLines[sideLen - 1 - suffix]
  ) {
    suffix += 1;
  }
  const baseMiddle = baseLines.slice(prefix, baseLen - suffix);
  const sideMiddle = sideLines.slice(prefix, sideLen - suffix);
  if (baseMiddle.length === 0 && sideMiddle.length === 0) {
    return { hunks: [], truncated: false };
  }

  const ops = myersOps(baseMiddle, sideMiddle, maxD);
  if (!ops) {
    return {
      hunks: [
        {
          side,
          baseStart: prefix,
          baseEnd: baseLen - suffix,
          sideStart: prefix,
          sideEnd: sideLen - suffix,
        },
      ],
      truncated: true,
    };
  }

  const hunks: ConflictLineHunk[] = [];
  let baseIndex = prefix;
  let sideIndex = prefix;
  let current: ConflictLineHunk | null = null;
  const close = () => {
    if (current) {
      hunks.push(current);
      current = null;
    }
  };
  for (const op of ops) {
    if (op === 'equal') {
      close();
      baseIndex += 1;
      sideIndex += 1;
      continue;
    }
    if (!current) {
      current = {
        side,
        baseStart: baseIndex,
        baseEnd: baseIndex,
        sideStart: sideIndex,
        sideEnd: sideIndex,
      };
    }
    if (op === 'delete') {
      baseIndex += 1;
      current.baseEnd = baseIndex;
    } else {
      sideIndex += 1;
      current.sideEnd = sideIndex;
    }
  }
  close();
  return { hunks, truncated: false };
}

/** Готовит статическую часть diff (`base → ours`, `base → theirs`) один раз на файл. */
export function prepareConflictDiff(input: {
  base: string | null | undefined;
  ours: string | null | undefined;
  theirs: string | null | undefined;
}): ConflictDiffStatic {
  const baseText = input.base ?? '';
  const oursText = input.ours ?? '';
  const theirsText = input.theirs ?? '';
  const baseLines = splitConflictLines(baseText);
  const oursLines = splitConflictLines(oursText);
  const theirsLines = splitConflictLines(theirsText);
  const ours = diffLineHunks(baseLines, oursLines, 'ours');
  const theirs = diffLineHunks(baseLines, theirsLines, 'theirs');
  return {
    baseLines,
    oursLines,
    theirsLines,
    oursHunks: ours.hunks,
    theirsHunks: theirs.hunks,
    diffTruncated: ours.truncated || theirs.truncated,
  };
}

function rangesOverlap(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
): boolean {
  const aInsert = aStart === aEnd;
  const bInsert = bStart === bEnd;
  if (aInsert && bInsert) return aStart === bStart;
  if (aInsert) {
    return (aStart >= bStart && aStart < bEnd) || aStart === bStart;
  }
  if (bInsert) {
    return (bStart >= aStart && bStart < aEnd) || bStart === aStart;
  }
  return aStart < bEnd && bStart < aEnd;
}

function hunkRangesOverlap(a: ConflictLineHunk, b: ConflictLineHunk): boolean {
  return rangesOverlap(a.baseStart, a.baseEnd, b.baseStart, b.baseEnd);
}

function tokenizeLine(text: string): string[] {
  if (!text) return [];
  return text.match(/[\p{L}\p{N}_$]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? [];
}

function charFallbackWordDiff(
  oldText: string,
  newText: string,
): { oldSegments: ConflictWordSegment[]; newSegments: ConflictWordSegment[] } {
  const oldLen = oldText.length;
  const newLen = newText.length;
  let prefix = 0;
  const minLen = Math.min(oldLen, newLen);
  while (prefix < minLen && oldText[prefix] === newText[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < oldLen - prefix &&
    suffix < newLen - prefix &&
    oldText[oldLen - 1 - suffix] === newText[newLen - 1 - suffix]
  ) {
    suffix += 1;
  }
  const oldSegments: ConflictWordSegment[] = [];
  const newSegments: ConflictWordSegment[] = [];
  const oldEnd = oldLen - suffix;
  const newEnd = newLen - suffix;
  if (prefix < oldEnd) {
    oldSegments.push({ start: prefix, end: oldEnd, kind: 'removed' });
  }
  if (prefix < newEnd) {
    newSegments.push({
      start: prefix,
      end: newEnd,
      kind: oldLen > 0 ? 'changed' : 'added',
    });
  }
  return { oldSegments, newSegments };
}

/**
 * Слово-уровневый diff двух строк: возвращает фрагменты изменений в
 * координатах старой и новой строки (для inline-подсветки в Monaco).
 */
export function computeConflictWordDiff(
  oldText: string,
  newText: string,
): { oldSegments: ConflictWordSegment[]; newSegments: ConflictWordSegment[] } {
  if (oldText === newText) return { oldSegments: [], newSegments: [] };
  if (
    oldText.length > MAX_WORD_DIFF_LINE_LENGTH ||
    newText.length > MAX_WORD_DIFF_LINE_LENGTH
  ) {
    return charFallbackWordDiff(oldText, newText);
  }
  const oldTokens = tokenizeLine(oldText);
  const newTokens = tokenizeLine(newText);
  if (oldTokens.length === 0 || newTokens.length === 0) {
    return charFallbackWordDiff(oldText, newText);
  }
  const ops = myersOps(oldTokens, newTokens, MAX_WORD_DIFF_D);
  if (!ops) return charFallbackWordDiff(oldText, newText);

  const oldSegments: ConflictWordSegment[] = [];
  const newSegments: ConflictWordSegment[] = [];
  let oldIndex = 0;
  let newIndex = 0;
  let oldPos = 0;
  let newPos = 0;
  let runActive = false;
  let runOldStart = 0;
  let runOldEnd = 0;
  let runNewStart = 0;
  let runNewEnd = 0;
  let runHasDelete = false;
  let runHasInsert = false;

  const flushRun = () => {
    if (!runActive) return;
    if (runHasDelete && runOldEnd > runOldStart) {
      oldSegments.push({ start: runOldStart, end: runOldEnd, kind: 'removed' });
    }
    if (runHasInsert && runNewEnd > runNewStart) {
      newSegments.push({
        start: runNewStart,
        end: runNewEnd,
        kind: runHasDelete ? 'changed' : 'added',
      });
    }
    runActive = false;
    runOldStart = oldPos;
    runOldEnd = oldPos;
    runNewStart = newPos;
    runNewEnd = newPos;
    runHasDelete = false;
    runHasInsert = false;
  };

  for (const op of ops) {
    if (op === 'equal') {
      flushRun();
      oldPos += oldTokens[oldIndex]?.length ?? 0;
      newPos += newTokens[newIndex]?.length ?? 0;
      oldIndex += 1;
      newIndex += 1;
      continue;
    }
    if (!runActive) {
      runActive = true;
      runOldStart = oldPos;
      runOldEnd = oldPos;
      runNewStart = newPos;
      runNewEnd = newPos;
    }
    if (op === 'delete') {
      oldPos += oldTokens[oldIndex]?.length ?? 0;
      oldIndex += 1;
      runOldEnd = oldPos;
      runHasDelete = true;
    } else {
      newPos += newTokens[newIndex]?.length ?? 0;
      newIndex += 1;
      runNewEnd = newPos;
      runHasInsert = true;
    }
  }
  flushRun();
  return { oldSegments, newSegments };
}

function makeUnchangedSlice(startLine: number, endLine: number): ConflictSideSlice {
  return { startLine, endLine, lines: [] };
}

function clampRange(range: ConflictLineRange, lineCount: number): ConflictLineRange {
  const startLine = Math.max(0, Math.min(range.startLine, lineCount));
  const endLine = Math.max(startLine, Math.min(range.endLine, lineCount));
  return { startLine, endLine };
}

function sequenceMatchesAt(lines: string[], start: number, sequence: string[]): boolean {
  if (start < 0 || start + sequence.length > lines.length) return false;
  for (let i = 0; i < sequence.length; i += 1) {
    if (lines[start + i] !== sequence[i]) return false;
  }
  return true;
}

/**
 * Ищет текст блока внутри выровненного слайса стороны (не по всему файлу),
 * поэтому повторяющиеся фрагменты выше/ниже конфликта не перебивают диапазон.
 */
function resolveBlockTextInSlice(
  lines: string[],
  slice: ConflictLineRange,
  blockText: string | undefined,
): ConflictLineRange | null {
  if (blockText === undefined) return null;
  const sequence = splitConflictLines(blockText);
  if (sequence.length === 0) {
    return { startLine: slice.startLine, endLine: slice.startLine };
  }
  if (sequenceMatchesAt(lines, slice.startLine, sequence)) {
    return {
      startLine: slice.startLine,
      endLine: Math.min(slice.endLine, slice.startLine + sequence.length),
    };
  }
  const maxStart = slice.endLine - sequence.length;
  for (let start = slice.startLine; start <= maxStart; start += 1) {
    if (sequenceMatchesAt(lines, start, sequence)) {
      return { startLine: start, endLine: start + sequence.length };
    }
  }
  return null;
}

function findSequenceFrom(
  lines: string[],
  sequence: string[],
  from: number,
): number {
  if (sequence.length === 0) return Math.max(0, Math.min(from, lines.length));
  const maxStart = lines.length - sequence.length;
  for (let start = Math.max(0, from); start <= maxStart; start += 1) {
    if (sequenceMatchesAt(lines, start, sequence)) return start;
  }
  return -1;
}

interface InternalChunk {
  chunk: ConflictDiffChunk;
  hunks: ConflictLineHunk[];
}

interface Cluster {
  start: number;
  end: number;
  hunks: ConflictLineHunk[];
}

function buildClusters(hunks: ConflictLineHunk[]): Cluster[] {
  const sorted = [...hunks].sort(
    (a, b) =>
      a.baseStart - b.baseStart ||
      a.baseEnd - b.baseEnd ||
      a.side.localeCompare(b.side),
  );
  const clusters: Cluster[] = [];
  for (const hunk of sorted) {
    const last = clusters[clusters.length - 1];
    if (
      last &&
      rangesOverlap(last.start, last.end, hunk.baseStart, hunk.baseEnd)
    ) {
      last.start = Math.min(last.start, hunk.baseStart);
      last.end = Math.max(last.end, hunk.baseEnd);
      last.hunks.push(hunk);
    } else {
      clusters.push({
        start: hunk.baseStart,
        end: hunk.baseEnd,
        hunks: [hunk],
      });
    }
  }
  return clusters;
}

function isConflictCluster(cluster: Cluster): boolean {
  const ours = cluster.hunks.filter((hunk) => hunk.side === 'ours');
  const theirs = cluster.hunks.filter((hunk) => hunk.side === 'theirs');
  return ours.some((a) => theirs.some((b) => hunkRangesOverlap(a, b)));
}

/**
 * Строит полную выровненную модель чанков для текущего `result` (с маркерами
 * конфликтов и ручными правками) относительно `base`/`ours`/`theirs`.
 */
export function buildConflictDiffModel(
  staticDiff: ConflictDiffStatic,
  resultText: string,
  rawBlocks: ConflictBlockLike[] = [],
): ConflictDiffModel {
  const resultLines = splitConflictLines(resultText);
  const resultDiff = diffLineHunks(staticDiff.baseLines, resultLines, 'result');
  const allHunks: ConflictLineHunk[] = [
    ...staticDiff.oursHunks,
    ...staticDiff.theirsHunks,
    ...resultDiff.hunks,
  ];
  const clusters = buildClusters(allHunks);
  const chunks: InternalChunk[] = [];

  const sideCursor: Record<'ours' | 'theirs' | 'result', number> = {
    ours: 0,
    theirs: 0,
    result: 0,
  };
  let baseCursor = 0;

  const pushUnchanged = (baseStart: number, baseEnd: number) => {
    const length = baseEnd - baseStart;
    if (length <= 0) return;
    const oursStart = sideCursor.ours;
    const theirsStart = sideCursor.theirs;
    const resultStart = sideCursor.result;
    sideCursor.ours += length;
    sideCursor.theirs += length;
    sideCursor.result += length;
    chunks.push({
      chunk: {
        id: `unchanged:${baseStart}:${baseEnd}`,
        kind: 'unchanged',
        base: makeUnchangedSlice(baseStart, baseEnd),
        ours: makeUnchangedSlice(oursStart, oursStart + length),
        theirs: makeUnchangedSlice(theirsStart, theirsStart + length),
        result: makeUnchangedSlice(resultStart, resultStart + length),
        changedSides: [],
        blockIndices: [],
      },
      hunks: [],
    });
  };

  for (const cluster of clusters) {
    const clusterStart = Math.max(cluster.start, baseCursor);
    const clusterEnd = Math.max(cluster.end, clusterStart);
    if (clusterStart > baseCursor) {
      pushUnchanged(baseCursor, clusterStart);
    }
    const baseLength = clusterEnd - clusterStart;
    const sideRanges: Record<'ours' | 'theirs' | 'result', ConflictLineRange> = {
      ours: { startLine: sideCursor.ours, endLine: sideCursor.ours },
      theirs: { startLine: sideCursor.theirs, endLine: sideCursor.theirs },
      result: { startLine: sideCursor.result, endLine: sideCursor.result },
    };
    for (const side of ['ours', 'theirs', 'result'] as const) {
      const start = sideCursor[side];
      let delta = 0;
      for (const hunk of cluster.hunks) {
        if (hunk.side !== side) continue;
        delta +=
          hunk.sideEnd - hunk.sideStart - (hunk.baseEnd - hunk.baseStart);
      }
      const end = Math.max(start, start + baseLength + delta);
      sideRanges[side] = { startLine: start, endLine: end };
      sideCursor[side] = end;
    }
    const conflict = isConflictCluster(cluster);
    const changedSides: ConflictDiffSide[] = [];
    const seenSides = new Set(cluster.hunks.map((hunk) => hunk.side));
    if (seenSides.has('ours')) changedSides.push('ours');
    if (seenSides.has('theirs')) changedSides.push('theirs');
    if (seenSides.has('result')) changedSides.push('result');
    chunks.push({
      chunk: {
        id: `${conflict ? 'conflict' : 'change'}:${clusterStart}:${clusterEnd}`,
        kind: conflict ? 'conflict' : 'change',
        base: makeUnchangedSlice(clusterStart, clusterEnd),
        ours: makeUnchangedSlice(sideRanges.ours.startLine, sideRanges.ours.endLine),
        theirs: makeUnchangedSlice(sideRanges.theirs.startLine, sideRanges.theirs.endLine),
        result: makeUnchangedSlice(sideRanges.result.startLine, sideRanges.result.endLine),
        changedSides,
        blockIndices: [],
      },
      hunks: cluster.hunks,
    });
    baseCursor = clusterEnd;
  }
  if (baseCursor < staticDiff.baseLines.length) {
    pushUnchanged(baseCursor, staticDiff.baseLines.length);
  }

  const resultLineCount = resultLines.length;
  const blockRanges: ConflictBlockRange[] = [];
  const fallbackCursor: Record<ConflictDiffSide, number> = {
    base: 0,
    ours: 0,
    theirs: 0,
    result: 0,
  };

  const resolveSideRange = (
    side: 'base' | 'ours' | 'theirs',
    lines: string[],
    chunkSlice: ConflictLineRange | null,
    blockText: string | undefined,
  ): ConflictLineRange => {
    if (side === 'base' && blockText === undefined && chunkSlice) {
      return clampRange(chunkSlice, lines.length);
    }
    if (chunkSlice) {
      const resolved = resolveBlockTextInSlice(lines, chunkSlice, blockText);
      if (resolved) {
        fallbackCursor[side] = Math.max(fallbackCursor[side], resolved.endLine);
        return clampRange(resolved, lines.length);
      }
    }
    const sequence = splitConflictLines(blockText);
    if (sequence.length === 0) {
      const pos = clampRange(
        { startLine: fallbackCursor[side], endLine: fallbackCursor[side] },
        lines.length,
      );
      return pos;
    }
    const start = findSequenceFrom(lines, sequence, fallbackCursor[side]);
    if (start < 0) {
      const pos = clampRange(
        { startLine: fallbackCursor[side], endLine: fallbackCursor[side] },
        lines.length,
      );
      return pos;
    }
    fallbackCursor[side] = start + sequence.length;
    return { startLine: start, endLine: start + sequence.length };
  };

  const sortedBlocks = [...rawBlocks].sort(
    (a, b) => (a.index ?? 0) - (b.index ?? 0),
  );
  for (let position = 0; position < sortedBlocks.length; position += 1) {
    const block = sortedBlocks[position]!;
    const index = block.index ?? position;
    const rawStart = Math.max(0, (block.startLine ?? 1) - 1);
    const rawEnd = Math.max(rawStart + 1, block.endLine ?? rawStart + 1);
    let resultRange: ConflictLineRange = clampRange(
      { startLine: rawStart, endLine: rawEnd },
      resultLineCount,
    );
    let matched: InternalChunk | null = null;
    let bestOverlap = 0;
    for (const item of chunks) {
      const slice = item.chunk.result;
      if (item.chunk.kind === 'unchanged' && slice.endLine <= slice.startLine) continue;
      const overlap = Math.max(
        0,
        Math.min(slice.endLine, resultRange.endLine) -
          Math.max(slice.startLine, resultRange.startLine),
      );
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        matched = item;
      }
    }
    if (!matched) {
      for (const item of chunks) {
        const slice = item.chunk.result;
        if (
          resultRange.startLine >= slice.startLine &&
          resultRange.startLine < slice.endLine
        ) {
          matched = item;
          break;
        }
      }
    }
    if (!matched) {
      resultRange = clampRange(resultRange, resultLineCount);
      blockRanges.push({
        index,
        chunkId: null,
        result: resultRange,
        ours: resolveSideRange('ours', staticDiff.oursLines, null, block.ours),
        theirs: resolveSideRange('theirs', staticDiff.theirsLines, null, block.theirs),
        base: resolveSideRange('base', staticDiff.baseLines, null, block.base),
      });
      continue;
    }
    const chunk = matched.chunk;
    if (chunk.kind !== 'conflict') {
      chunk.kind = 'conflict';
      chunk.id = `conflict:${chunk.base.startLine}:${chunk.base.endLine}`;
    }
    if (!chunk.blockIndices.includes(index)) chunk.blockIndices.push(index);
    const sliceResult = chunk.result;
    resultRange = clampRange(
      {
        startLine: Math.max(sliceResult.startLine, resultRange.startLine),
        endLine: Math.min(sliceResult.endLine, resultRange.endLine),
      },
      resultLineCount,
    );
    const baseRange = resolveSideRange(
      'base',
      staticDiff.baseLines,
      { startLine: chunk.base.startLine, endLine: chunk.base.endLine },
      block.base,
    );
    const oursRange = resolveSideRange(
      'ours',
      staticDiff.oursLines,
      { startLine: chunk.ours.startLine, endLine: chunk.ours.endLine },
      block.ours,
    );
    const theirsRange = resolveSideRange(
      'theirs',
      staticDiff.theirsLines,
      { startLine: chunk.theirs.startLine, endLine: chunk.theirs.endLine },
      block.theirs,
    );
    blockRanges.push({
      index,
      chunkId: chunk.id,
      result: resultRange,
      ours: oursRange,
      theirs: theirsRange,
      base: baseRange,
    });
  }
  blockRanges.sort((a, b) => a.index - b.index);

  // Заполняем статусы строк и слово-уровневые фрагменты для изменённых чанков.
  for (const item of chunks) {
    const chunk = item.chunk;
    if (chunk.kind === 'unchanged') continue;
    const blockRangesInChunk = blockRanges.filter(
      (range) => range.chunkId === chunk.id,
    );
    const baseLinesSlice = staticDiff.baseLines;
    const oursLinesSlice = staticDiff.oursLines;
    const theirsLinesSlice = staticDiff.theirsLines;

    const makeBaseLines = (): ConflictDiffLine[] => {
      const result: ConflictDiffLine[] = [];
      for (let line = chunk.base.startLine; line < chunk.base.endLine; line += 1) {
        result.push({
          lineNumber: line,
          text: baseLinesSlice[line] ?? '',
          status: 'removed',
        });
      }
      return result;
    };
    const makeSideLines = (
      startLine: number,
      endLine: number,
      lines: string[],
    ): ConflictDiffLine[] => {
      const result: ConflictDiffLine[] = [];
      for (let line = startLine; line < endLine; line += 1) {
        result.push({
          lineNumber: line,
          text: lines[line] ?? '',
          status: 'unchanged',
        });
      }
      return result;
    };

    const baseLinesOut = makeBaseLines();
    const oursLinesOut = makeSideLines(
      chunk.ours.startLine,
      chunk.ours.endLine,
      oursLinesSlice,
    );
    const theirsLinesOut = makeSideLines(
      chunk.theirs.startLine,
      chunk.theirs.endLine,
      theirsLinesSlice,
    );
    const resultLinesOut = makeSideLines(
      chunk.result.startLine,
      chunk.result.endLine,
      resultLines,
    );

    const sideOutputs = {
      ours: { lines: oursLinesOut, start: chunk.ours.startLine },
      theirs: { lines: theirsLinesOut, start: chunk.theirs.startLine },
      result: { lines: resultLinesOut, start: chunk.result.startLine },
    };

    for (const side of ['ours', 'theirs', 'result'] as const) {
      const output = sideOutputs[side];
      const sideHunks = item.hunks
        .filter((hunk) => hunk.side === side)
        .sort((a, b) => a.baseStart - b.baseStart || a.sideStart - b.sideStart);
      for (const hunk of sideHunks) {
        const baseLength = hunk.baseEnd - hunk.baseStart;
        const sideLength = hunk.sideEnd - hunk.sideStart;
        const sideOffset = hunk.sideStart - output.start;
        if (baseLength === 0) {
          for (let k = 0; k < sideLength; k += 1) {
            const line = output.lines[sideOffset + k];
            if (line) line.status = 'added';
          }
          continue;
        }
        if (sideLength === 0) continue;
        const pair = Math.min(baseLength, sideLength);
        for (let k = 0; k < pair; k += 1) {
          const line = output.lines[sideOffset + k];
          if (!line) continue;
          line.status = 'modified';
          const oldText = baseLinesSlice[hunk.baseStart + k] ?? '';
          const wordDiff = computeConflictWordDiff(oldText, line.text);
          if (wordDiff.newSegments.length > 0) line.words = wordDiff.newSegments;
          const baseLine = baseLinesOut[hunk.baseStart + k - chunk.base.startLine];
          if (baseLine) {
            if (baseLine.status === 'removed') baseLine.status = 'modified';
            if (
              (!baseLine.words || baseLine.words.length === 0) &&
              wordDiff.oldSegments.length > 0
            ) {
              baseLine.words = wordDiff.oldSegments;
            }
          }
        }
        for (let k = pair; k < sideLength; k += 1) {
          const line = output.lines[sideOffset + k];
          if (line) line.status = 'added';
        }
      }
    }

    // Подсвечиваем строки конфликтных блоков и проставляем blockIndex.
    for (const blockRange of blockRangesInChunk) {
      const markBlock = (
        lines: ConflictDiffLine[],
        sliceStart: number,
        range: ConflictLineRange,
        conflict: boolean,
      ) => {
        const from = Math.max(range.startLine, sliceStart);
        const to = Math.min(range.endLine, sliceStart + lines.length);
        for (let line = from; line < to; line += 1) {
          const entry = lines[line - sliceStart];
          if (!entry) continue;
          entry.blockIndex = blockRange.index;
          if (conflict) {
            entry.status = 'conflict';
            entry.words = undefined;
          }
        }
      };
      markBlock(baseLinesOut, chunk.base.startLine, blockRange.base, false);
      markBlock(oursLinesOut, chunk.ours.startLine, blockRange.ours, false);
      markBlock(theirsLinesOut, chunk.theirs.startLine, blockRange.theirs, false);
      markBlock(
        resultLinesOut,
        chunk.result.startLine,
        blockRange.result,
        true,
      );
    }
    if (chunk.kind === 'conflict') {
      for (const line of resultLinesOut) {
        if (line.status === 'conflict') continue;
        if (/^(<{7}|={7}|>{7})(?: |$)/.test(line.text)) {
          line.status = 'conflict';
          line.words = undefined;
        }
      }
    }

    chunk.base.lines = baseLinesOut;
    chunk.ours.lines = oursLinesOut;
    chunk.theirs.lines = theirsLinesOut;
    chunk.result.lines = resultLinesOut;
    if (blockRangesInChunk.length === 0 && chunk.kind === 'conflict') {
      // Конфликт без переданных блоков — помечаем хотя бы result как conflict.
      for (const line of resultLinesOut) {
        if (line.status !== 'unchanged') line.status = 'conflict';
      }
    }
  }

  let changes = 0;
  let conflicts = 0;
  let unchangedLines = 0;
  for (const item of chunks) {
    if (item.chunk.kind === 'unchanged') {
      unchangedLines += item.chunk.base.endLine - item.chunk.base.startLine;
      continue;
    }
    changes += 1;
    if (item.chunk.kind === 'conflict') conflicts += 1;
  }
  return {
    chunks: chunks.map((item) => item.chunk),
    blocks: blockRanges,
    stats: {
      changes,
      conflicts,
      unchangedLines,
      diffTruncated: staticDiff.diffTruncated || resultDiff.truncated,
    },
  };
}

/** Достаёт диапазон блока в произвольной колонке (для навигации/подсветки). */
export function getBlockRangeForSide(
  model: ConflictDiffModel | null,
  blockIndex: number,
  side: ConflictDiffSide,
): ConflictLineRange | null {
  if (!model) return null;
  const block = model.blocks.find((item) => item.index === blockIndex);
  if (!block) return null;
  return block[side];
}

/** Формирует безопасный фрагмент для «Принять оба» (ours + theirs). */
export function combineConflictSides(ours: string, theirs: string): string {
  if (!ours) return theirs;
  if (!theirs) return ours;
  const separator = ours.endsWith('\n') ? '' : '\n';
  return `${ours}${separator}${theirs}`;
}
