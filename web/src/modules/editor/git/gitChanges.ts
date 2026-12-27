export type GitChangeType = 'added' | 'modified' | 'deleted';

export interface GitChangeBlock {
  id: number;
  type: GitChangeType;
  /** 1-based номер строки в текущем (изменённом) файле, к которой привязан маркер. */
  startLine: number;
  /** 1-based последняя строка блока (включительно); для deleted совпадает с startLine. */
  endLine: number;
  /** Строки исходной версии (HEAD), относящиеся к изменению. */
  originalLines: string[];
  /** Строки текущей версии (буфера редактора), относящиеся к изменению. */
  newLines: string[];
}

type DiffOpType = 'equal' | 'delete' | 'insert';

interface DiffOp {
  type: DiffOpType;
  value: string;
}

/** Разбивает текст на строки без учёта CRLF/LF. */
export function splitLines(text: string): string[] {
  if (text === '') return [];
  return text.replace(/\r\n?/g, '\n').split('\n');
}

/**
 * Усечённый алгоритм Майерса (O((N+M)·D)): ищет кратчайший набор вставок/удалений.
 * Ограничение maxD защищает от взрывного роста памяти на полностью переписанных
 * больших файлах — в этом случае возвращается грубая замена всего блока.
 */
function diffLinesMyers(a: string[], b: string[]): DiffOp[] {
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const prefixOps: DiffOp[] = [];
  for (let i = 0; i < prefix; i += 1) prefixOps.push({ type: 'equal', value: a[i] });

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  const midOps: DiffOp[] = [];

  if (aMid.length === 0) {
    for (const line of bMid) midOps.push({ type: 'insert', value: line });
  } else if (bMid.length === 0) {
    for (const line of aMid) midOps.push({ type: 'delete', value: line });
  } else {
    const n = aMid.length;
    const m = bMid.length;
    const maxD = Math.min(n + m, 600);
    const offset = maxD;
    const v = new Int32Array(2 * maxD + 1);
    const trace: Int32Array[] = [];
    let foundD = -1;

    for (let d = 0; d <= maxD; d += 1) {
      trace.push(v.slice());
      for (let k = -d; k <= d; k += 2) {
        let x: number;
        if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
          x = v[offset + k + 1];
        } else {
          x = v[offset + k - 1] + 1;
        }
        let y = x - k;
        while (x < n && y < m && aMid[x] === bMid[y]) {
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

    if (foundD < 0) {
      // Слишком большие распределённые изменения — показываем как один блок замены.
      for (const line of aMid) midOps.push({ type: 'delete', value: line });
      for (const line of bMid) midOps.push({ type: 'insert', value: line });
    } else {
      const ops: DiffOp[] = [];
      let x = n;
      let y = m;
      for (let d = foundD; d > 0; d -= 1) {
        const vPrev = trace[d];
        const k = x - y;
        let prevK: number;
        if (k === -d || (k !== d && vPrev[offset + k - 1] < vPrev[offset + k + 1])) {
          prevK = k + 1;
        } else {
          prevK = k - 1;
        }
        const prevX = vPrev[offset + prevK];
        const prevY = prevX - prevK;
        while (x > prevX && y > prevY) {
          ops.push({ type: 'equal', value: aMid[x - 1] });
          x -= 1;
          y -= 1;
        }
        if (x === prevX) {
          ops.push({ type: 'insert', value: bMid[y - 1] });
          y -= 1;
        } else {
          ops.push({ type: 'delete', value: aMid[x - 1] });
          x -= 1;
        }
      }
      while (x > 0 && y > 0) {
        ops.push({ type: 'equal', value: aMid[x - 1] });
        x -= 1;
        y -= 1;
      }
      while (x > 0) {
        ops.push({ type: 'delete', value: aMid[x - 1] });
        x -= 1;
      }
      while (y > 0) {
        ops.push({ type: 'insert', value: bMid[y - 1] });
        y -= 1;
      }
      ops.reverse();
      midOps.push(...ops);
    }
  }

  const suffixOps: DiffOp[] = [];
  for (let i = a.length - suffix; i < a.length; i += 1) {
    suffixOps.push({ type: 'equal', value: a[i] });
  }
  return [...prefixOps, ...midOps, ...suffixOps];
}

/**
 * Строит блоки изменений файла относительно версии из HEAD.
 */
export function computeGitChangeBlocks(
  originalContent: string,
  currentContent: string,
): GitChangeBlock[] {
  const originalLines = splitLines(originalContent);
  const currentLines = splitLines(currentContent);
  const ops = diffLinesMyers(originalLines, currentLines);
  const blocks: GitChangeBlock[] = [];

  let newLine = 1;
  let pendingDeletes: string[] = [];
  let pendingInserts: string[] = [];
  let blockStartNew = 1;

  const flush = () => {
    if (pendingDeletes.length === 0 && pendingInserts.length === 0) return;
    const id = blocks.length;
    if (pendingInserts.length > 0 && pendingDeletes.length > 0) {
      blocks.push({
        id,
        type: 'modified',
        startLine: blockStartNew,
        endLine: blockStartNew + pendingInserts.length - 1,
        originalLines: pendingDeletes.slice(),
        newLines: pendingInserts.slice(),
      });
    } else if (pendingInserts.length > 0) {
      blocks.push({
        id,
        type: 'added',
        startLine: blockStartNew,
        endLine: blockStartNew + pendingInserts.length - 1,
        originalLines: [],
        newLines: pendingInserts.slice(),
      });
    } else {
      const lineCount = Math.max(1, currentLines.length);
      // Маркер удаления ставим на строку, после которой вставлено удаление
      // (или на первую/последнюю строку, если удаление в начале/конце файла).
      const markerLine = Math.min(lineCount, Math.max(1, blockStartNew - 1));
      blocks.push({
        id,
        type: 'deleted',
        startLine: markerLine,
        endLine: markerLine,
        originalLines: pendingDeletes.slice(),
        newLines: [],
      });
    }
    pendingDeletes = [];
    pendingInserts = [];
  };

  for (const op of ops) {
    if (op.type === 'equal') {
      flush();
      newLine += 1;
      continue;
    }
    if (pendingDeletes.length === 0 && pendingInserts.length === 0) {
      blockStartNew = newLine;
    }
    if (op.type === 'delete') {
      pendingDeletes.push(op.value);
    } else {
      pendingInserts.push(op.value);
      newLine += 1;
    }
  }
  flush();

  return blocks;
}
