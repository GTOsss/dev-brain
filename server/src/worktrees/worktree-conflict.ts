import { execFile } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import type {
  WorktreeConflictBlock,
  WorktreeConflictFileDetails,
  WorktreeConflictFileSummary,
  WorktreeConflictState,
  WorktreeConflictStoredFile,
  WorktreeConflictSummary,
  WorktreeConflictType,
} from './worktree.types';

export const CONFLICT_MAX_FILE_BYTES = 1024 * 1024;

const GIT_TIMEOUT_MS = 30000;
const MAX_GIT_BUFFER = 32 * 1024 * 1024;

interface ConflictGitError extends Error {
  code?: string | number | null;
  stdout?: string | Buffer;
  stderr?: string | Buffer;
}

function runGitBuffer(
  args: string[],
  cwd: string,
  timeoutMs = GIT_TIMEOUT_MS,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd,
        encoding: 'buffer',
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
        },
        maxBuffer: MAX_GIT_BUFFER,
        timeout: timeoutMs,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          const execError = error as ConflictGitError;
          execError.stdout = stdout as Buffer;
          execError.stderr = stderr as Buffer;
          reject(execError);
          return;
        }
        resolve(stdout as Buffer);
      },
    );
  });
}

async function runGitText(
  args: string[],
  cwd: string,
  options: { allowFailure?: boolean } = {},
): Promise<string> {
  try {
    const buffer = await runGitBuffer(args, cwd);
    return buffer.toString('utf8');
  } catch (error) {
    if (options.allowFailure) {
      const execError = error as ConflictGitError;
      const out = execError.stdout ? execError.stdout.toString('utf8') : '';
      return out;
    }
    throw error;
  }
}

export function parseConflictBlocks(text: string): WorktreeConflictBlock[] {
  if (!text) return [];
  const lines: Array<{ raw: string; content: string; start: number; end: number }> = [];
  let offset = 0;
  const regex = /[^\n]*\n|[^\n]+$/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const raw = match[0];
    if (!raw) break;
    const withoutNewline = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
    const content = withoutNewline.endsWith('\r')
      ? withoutNewline.slice(0, -1)
      : withoutNewline;
    lines.push({ raw, content, start: offset, end: offset + raw.length });
    offset += raw.length;
    if (regex.lastIndex === text.length) break;
  }
  if (offset < text.length) {
    lines.push({ raw: text.slice(offset), content: text.slice(offset), start: offset, end: text.length });
  }

  const blocks: WorktreeConflictBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!/^<{7}(?: |$)/.test(lines[i].content)) {
      i += 1;
      continue;
    }
    const start = lines[i].start;
    const startLine = i + 1;
    let mode: 'ours' | 'base' | 'theirs' = 'ours';
    let sawSeparator = false;
    let sawBase = false;
    const ours: string[] = [];
    const base: string[] = [];
    const theirs: string[] = [];
    let j = i + 1;
    let end = -1;
    let endLine = startLine;
    while (j < lines.length) {
      const content = lines[j].content;
      if (mode === 'ours' && /^\|{7}(?: |$)/.test(content)) {
        mode = 'base';
        sawBase = true;
        j += 1;
        continue;
      }
      if (mode !== 'theirs' && /^={7}(?: |$)/.test(content)) {
        mode = 'theirs';
        sawSeparator = true;
        j += 1;
        continue;
      }
      if (/^>{7}(?: |$)/.test(content)) {
        end = lines[j].end;
        endLine = j + 1;
        j += 1;
        break;
      }
      if (mode === 'ours') ours.push(lines[j].raw);
      else if (mode === 'base') base.push(lines[j].raw);
      else theirs.push(lines[j].raw);
      j += 1;
    }
    if (sawSeparator && end >= 0) {
      const index = blocks.length;
      const oursText = ours.join('');
      const theirsText = theirs.join('');
      blocks.push({
        id: `block-${index}`,
        index,
        start,
        end,
        startLine,
        endLine,
        ours: oursText,
        theirs: theirsText,
        ...(sawBase ? { base: base.join('') } : {}),
        left: oursText,
        right: theirsText,
        our: oursText,
        their: theirsText,
      });
      i = j;
    } else {
      i += 1;
    }
  }
  return blocks;
}

function splitLinesKeepEnd(text: string): string[] {
  if (!text) return [];
  const lines: string[] = [];
  const regex = /[^\n]*\n|[^\n]+$/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    if (!match[0]) break;
    lines.push(match[0]);
    if (regex.lastIndex === text.length) break;
  }
  return lines;
}

interface DiffHunk {
  side: 'ours' | 'theirs';
  baseStart: number;
  baseEnd: number;
  lines: string[];
}

async function diffBaseToSide(
  base: string,
  side: string,
  sideName: 'ours' | 'theirs',
  workDir: string,
): Promise<DiffHunk[]> {
  if (base === side) return [];
  const baseFile = path.join(workDir, `base-${sideName}.txt`);
  const sideFile = path.join(workDir, `side-${sideName}.txt`);
  await fs.writeFile(baseFile, base, 'utf8');
  await fs.writeFile(sideFile, side, 'utf8');
  const output = await runGitText(
    [
      'diff',
      '--no-index',
      '--unified=0',
      '--no-color',
      '--text',
      '--no-ext-diff',
      '--',
      baseFile,
      sideFile,
    ],
    workDir,
    { allowFailure: true },
  );
  const sideLines = splitLinesKeepEnd(side);
  const hunks: DiffHunk[] = [];
  const headerRegex = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
  for (const line of output.split(/\r?\n/)) {
    const match = headerRegex.exec(line);
    if (!match) continue;
    const oldStart = Number(match[1]);
    const oldCount = match[2] === undefined ? 1 : Number(match[2]);
    const newStart = Number(match[3]);
    const newCount = match[4] === undefined ? 1 : Number(match[4]);
    const baseStart = oldCount === 0 ? oldStart : oldStart - 1;
    const baseEnd = baseStart + oldCount;
    const sideStart = newCount === 0 ? newStart : newStart - 1;
    const sideEnd = sideStart + newCount;
    hunks.push({
      side: sideName,
      baseStart,
      baseEnd,
      lines: sideLines.slice(sideStart, sideEnd),
    });
  }
  return hunks;
}

function hunksOverlap(a: DiffHunk, b: DiffHunk): boolean {
  if (a.side === b.side) return false;
  const aInsert = a.baseStart === a.baseEnd;
  const bInsert = b.baseStart === b.baseEnd;
  if (aInsert && bInsert) return a.baseStart === b.baseStart;
  if (aInsert) {
    return (
      (a.baseStart >= b.baseStart && a.baseStart < b.baseEnd) ||
      a.baseStart === b.baseStart
    );
  }
  if (bInsert) {
    return (
      (b.baseStart >= a.baseStart && b.baseStart < a.baseEnd) ||
      b.baseStart === a.baseStart
    );
  }
  return (
    a.baseStart < b.baseEnd &&
    b.baseStart < a.baseEnd &&
    (a.baseStart < b.baseEnd && b.baseStart < a.baseEnd) &&
    !(a.baseEnd <= b.baseStart || b.baseEnd <= a.baseStart)
  );
}

function applyHunks(baseLines: string[], clusterStart: number, hunks: DiffHunk[]): string {
  const sorted = [...hunks].sort((a, b) => a.baseStart - b.baseStart);
  let out = '';
  let cursor = clusterStart;
  for (const hunk of sorted) {
    const start = Math.max(cursor, hunk.baseStart);
    if (start > cursor) {
      out += baseLines.slice(cursor, start).join('');
      cursor = start;
    }
    if (hunk.baseStart < cursor) {
      // Перекрывающиеся хунки одного края не встречаются в обычном diff.
      out += hunk.lines.join('');
      cursor = Math.max(cursor, hunk.baseEnd);
      continue;
    }
    out += hunk.lines.join('');
    cursor = Math.max(cursor, hunk.baseEnd);
  }
  if (cursor < baseLines.length) {
    // cursor может выходить за пределы кластера — ограничиваем в вызывающем коде.
  }
  return out;
}

function renderConflictMarker(
  ours: string,
  theirs: string,
  baseLabel: string,
  branchLabel: string,
): string {
  const safeBase = baseLabel.replace(/[\r\n]/g, ' ').trim() || 'HEAD';
  const safeBranch = branchLabel.replace(/[\r\n]/g, ' ').trim() || 'theirs';
  const withNewline = (value: string) =>
    value && !value.endsWith('\n') ? `${value}\n` : value;
  return `<<<<<<< ${safeBase}\n${withNewline(ours)}=======\n${withNewline(theirs)}>>>>>>> ${safeBranch}\n`;
}

interface Diff3Result {
  result: string;
  variantOurs: string;
  variantTheirs: string;
  baseTexts: string[];
}

async function mergeText(
  baseText: string,
  oursText: string,
  theirsText: string,
  baseLabel: string,
  branchLabel: string,
): Promise<Diff3Result> {
  const baseLines = splitLinesKeepEnd(baseText);
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-brain-diff3-'));
  try {
    const oursHunks = await diffBaseToSide(baseText, oursText, 'ours', workDir);
    const theirsHunks = await diffBaseToSide(baseText, theirsText, 'theirs', workDir);
    const allHunks: DiffHunk[] = [...oursHunks, ...theirsHunks];
    const parent = allHunks.map((_, index) => index);
    const find = (x: number): number => {
      let root = x;
      while (parent[root] !== root) root = parent[root];
      while (parent[x] !== root) {
        const next = parent[x];
        parent[x] = root;
        x = next;
      }
      return root;
    };
    const union = (a: number, b: number) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };
    for (let i = 0; i < allHunks.length; i += 1) {
      for (let j = i + 1; j < allHunks.length; j += 1) {
        if (hunksOverlap(allHunks[i], allHunks[j])) union(i, j);
      }
    }
    const groups = new Map<number, DiffHunk[]>();
    allHunks.forEach((hunk, index) => {
      const root = find(index);
      const list = groups.get(root) ?? [];
      list.push(hunk);
      groups.set(root, list);
    });
    const clusters = Array.from(groups.values()).map((hunks) => {
      const start = Math.min(...hunks.map((h) => h.baseStart));
      const end = Math.max(...hunks.map((h) => h.baseEnd));
      const sides = new Set(hunks.map((h) => h.side));
      return { hunks, start, end, conflict: sides.size > 1 };
    });
    clusters.sort((a, b) => a.start - b.start || a.end - b.end);

    let result = '';
    let variantOurs = '';
    let variantTheirs = '';
    const baseTexts: string[] = [];
    let cursor = 0;
    for (const cluster of clusters) {
      if (cluster.start < cursor) {
        // Защита от неожиданного перекрытия кластеров: сдвигаем границу.
        cluster.start = cursor;
        if (cluster.end < cursor) cluster.end = cursor;
      }
      if (cluster.start > cursor) {
        const unchanged = baseLines.slice(cursor, cluster.start).join('');
        result += unchanged;
        variantOurs += unchanged;
        variantTheirs += unchanged;
      }
      if (cluster.conflict) {
        const oursInCluster = cluster.hunks.filter((h) => h.side === 'ours');
        const theirsInCluster = cluster.hunks.filter((h) => h.side === 'theirs');
        const clusterBase = baseLines.slice(cluster.start, cluster.end).join('');
        const oursTextInCluster =
          applyHunks(baseLines, cluster.start, oursInCluster) +
          tailAfterHunks(baseLines, cluster, oursInCluster);
        const theirsTextInCluster =
          applyHunks(baseLines, cluster.start, theirsInCluster) +
          tailAfterHunks(baseLines, cluster, theirsInCluster);
        const marker = renderConflictMarker(
          oursTextInCluster,
          theirsTextInCluster,
          baseLabel,
          branchLabel,
        );
        result += marker;
        variantOurs += marker;
        variantTheirs += marker;
        baseTexts.push(clusterBase);
      } else {
        const sideText = applyHunks(baseLines, cluster.start, cluster.hunks) +
          tailAfterHunks(baseLines, cluster, cluster.hunks);
        result += sideText;
        // Неблокирующие изменения применяются к результату целиком; кнопки
        // «применить изменения без конфликтов» слева/справа добавляют
        // неконфликтные изменения выбранной стороны, не откатывая уже
        // слитые неконфликтные изменения другой стороны.
        variantOurs += sideText;
        variantTheirs += sideText;
      }
      cursor = Math.max(cursor, cluster.end);
    }
    if (cursor < baseLines.length) {
      const rest = baseLines.slice(cursor).join('');
      result += rest;
      variantOurs += rest;
      variantTheirs += rest;
    }
    return { result, variantOurs, variantTheirs, baseTexts };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function tailAfterHunks(
  baseLines: string[],
  cluster: { start: number; end: number },
  hunks: DiffHunk[],
): string {
  if (hunks.length === 0) return baseLines.slice(cluster.start, cluster.end).join('');
  const lastEnd = Math.max(...hunks.map((h) => h.baseEnd));
  const tailStart = Math.max(cluster.start, lastEnd);
  if (tailStart >= cluster.end) return '';
  return baseLines.slice(tailStart, cluster.end).join('');
}

const ATOMIC_RENAME_RETRY_DELAYS_MS = [10, 25, 50, 100, 200];

function isRetryableRenameError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return (
    code === 'EPERM' ||
    code === 'EACCES' ||
    code === 'EBUSY' ||
    code === 'EEXIST' ||
    code === 'ENOTEMPTY'
  );
}

function atomicSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function atomicWriteJson(filePath: string, value: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
  );
  await fs.writeFile(tmpPath, JSON.stringify(value, null, 2), 'utf8');
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= ATOMIC_RENAME_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      await fs.rename(tmpPath, filePath);
      return;
    } catch (error) {
      lastError = error;
      if (!isRetryableRenameError(error)) break;
      const delay = ATOMIC_RENAME_RETRY_DELAYS_MS[attempt];
      if (delay === undefined) break;
      await atomicSleep(delay);
    }
  }
  if (!isRetryableRenameError(lastError)) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw lastError;
  }
  await fs.rm(filePath, { force: true }).catch(() => undefined);
  try {
    await fs.rename(tmpPath, filePath);
  } catch (error) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function readJson<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function conflictProjectKey(projectPath: string): string {
  return createHash('sha1').update(path.resolve(projectPath)).digest('hex').slice(0, 16);
}

/**
 * Файловое хранилище активных разрешений конфликтов:
 * `<conflictRoot>/<projectKey>/<conflictId>.json`.
 * ConflictRoot = `<DATA_DIR>/merge-conflicts`.
 */
export class ConflictStore {
  constructor(private readonly conflictRoot: string) {}

  projectDir(projectPath: string): string {
    return path.join(this.conflictRoot, conflictProjectKey(projectPath));
  }

  statePath(projectPath: string, conflictId: string): string {
    return path.join(this.projectDir(projectPath), `${conflictId}.json`);
  }

  async save(state: WorktreeConflictState): Promise<void> {
    await atomicWriteJson(this.statePath(state.projectPath, state.conflictId), state);
  }

  async read(projectPath: string, conflictId: string): Promise<WorktreeConflictState | null> {
    if (!conflictId || /[\\/]/.test(conflictId)) return null;
    const state = await readJson<WorktreeConflictState>(
      this.statePath(projectPath, conflictId),
    );
    if (!state?.conflictId) return null;
    return state;
  }

  async list(projectPath: string): Promise<WorktreeConflictState[]> {
    const dir = this.projectDir(projectPath);
    let entries: string[];
    try {
      entries = await fs.readdir(dir);
    } catch {
      return [];
    }
    const states: WorktreeConflictState[] = [];
    for (const name of entries) {
      if (!name.endsWith('.json') || name.startsWith('.')) continue;
      const state = await readJson<WorktreeConflictState>(path.join(dir, name));
      if (state?.conflictId) states.push(state);
    }
    states.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return states;
  }

  async findBySession(
    projectPath: string,
    sessionId: string,
  ): Promise<WorktreeConflictState | null> {
    const states = await this.list(projectPath);
    return states.find((state) => state.sessionId === sessionId) ?? null;
  }

  async findByProject(projectPath: string): Promise<WorktreeConflictState | null> {
    const states = await this.list(projectPath);
    return states[0] ?? null;
  }

  async remove(projectPath: string, conflictId: string): Promise<void> {
    if (!conflictId || /[\\/]/.test(conflictId)) return;
    await fs.rm(this.statePath(projectPath, conflictId), { force: true }).catch(() => undefined);
    // Подчищаем временные файлы конфликта, если остались.
    const dir = this.projectDir(projectPath);
    const prefix = `.${conflictId}.json.`;
    try {
      const entries = await fs.readdir(dir);
      for (const name of entries) {
        if (name.startsWith(prefix)) {
          await fs.rm(path.join(dir, name), { force: true }).catch(() => undefined);
        }
      }
    } catch {
      // каталога может не быть
    }
  }

  async removeForSession(projectPath: string, sessionId: string): Promise<void> {
    const states = await this.list(projectPath);
    for (const state of states) {
      if (state.sessionId === sessionId) {
        await this.remove(projectPath, state.conflictId);
      }
    }
  }
}

export function conflictStoreFromJobPath(jobPath: string): ConflictStore {
  const dataDir = path.resolve(path.dirname(jobPath), '..', '..');
  return new ConflictStore(path.join(dataDir, 'merge-conflicts'));
}

interface TreeEntry {
  mode: string;
  type: string;
  hash: string;
  path: string;
}

async function lsTree(repoRoot: string, ref: string, filePath: string): Promise<TreeEntry | null> {
  try {
    const output = await runGitText(['ls-tree', '-z', ref, '--', filePath], repoRoot);
    const entries = output.split('\0').filter(Boolean);
    for (const entry of entries) {
      const tab = entry.indexOf('\t');
      if (tab < 0) continue;
      const [mode, type, hash] = entry.slice(0, tab).trim().split(/\s+/);
      const entryPath = entry.slice(tab + 1);
      if (entryPath === filePath && mode && type && hash) {
        return { mode, type, hash, path: entryPath };
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function catFile(repoRoot: string, hash: string): Promise<Buffer | null> {
  try {
    return await runGitBuffer(['cat-file', 'blob', hash], repoRoot);
  } catch {
    return null;
  }
}

function decodeSide(buffer: Buffer | null): {
  exists: boolean;
  binary: boolean;
  text: string | null;
  truncated: boolean;
  size: number;
} {
  if (!buffer) {
    return { exists: false, binary: false, text: null, truncated: false, size: 0 };
  }
  const binary = buffer.includes(0);
  if (binary) {
    return { exists: true, binary: true, text: null, truncated: false, size: buffer.length };
  }
  const truncated = buffer.length > CONFLICT_MAX_FILE_BYTES;
  const slice = truncated ? buffer.subarray(0, CONFLICT_MAX_FILE_BYTES) : buffer;
  return {
    exists: true,
    binary: false,
    text: slice.toString('utf8'),
    truncated,
    size: buffer.length,
  };
}

export interface CreateConflictInput {
  store: ConflictStore;
  repoRoot: string;
  projectPath: string;
  projectId?: string | null;
  sessionId: string;
  branch: string;
  baseBranch: string;
  expectedHead: string;
  branchHead?: string | null;
  /** Явная общая база (снимок S / основная ветка H); undefined — merge-base. */
  mergeBase?: string | null;
  /** Явные версии сторон для данных трёх панелей (по умолчанию expectedHead/branch). */
  oursRef?: string | null;
  theirsRef?: string | null;
  worktreePath?: string | null;
  commitMessage: string;
  conflicts: string[];
  autoTree?: string | null;
  kind?: 'branch' | 'working-copy' | null;
  targetCommit?: string | null;
  workingCopySnapshot?: string | null;
  /** Не сохранять состояние в store (dry-run предпросмотра). */
  skipSave?: boolean;
}

function buildStoredSummaryFields(
  file: WorktreeConflictStoredFile,
): WorktreeConflictFileSummary {
  const remaining = computeRemainingConflicts(file);
  return {
    path: file.path,
    conflictType: file.conflictType,
    autoMerged: file.autoMerged,
    status: file.status,
    binary: file.binary,
    oursDeleted: file.oursDeleted,
    theirsDeleted: file.theirsDeleted,
    baseDeleted: file.baseDeleted,
    conflictCount: remaining,
    totalConflicts: file.totalConflicts ?? remaining,
    remainingConflicts: remaining,
    truncated: file.truncated,
    hasDraft: Boolean(file.hasDraft),
    draftSavedAt: file.draftSavedAt ?? null,
    draftDeleted: file.draftDeleted === true,
    resolvedChoice: file.resolvedChoice ?? null,
  };
}

function currentTextOf(file: WorktreeConflictStoredFile): string | null {
  if (file.draftDeleted === true) return null;
  if (typeof file.draftContent === 'string') return file.draftContent;
  return file.result;
}

export function computeRemainingConflicts(file: WorktreeConflictStoredFile): number {
  if (file.autoMerged) return 0;
  if (file.status === 'resolved') return 0;
  if (file.binary || file.conflictType === 'modify/delete' || file.conflictType === 'delete/modify' || file.conflictType === 'binary') {
    return 1;
  }
  const text = currentTextOf(file);
  if (text === null) return file.totalConflicts ?? 1;
  const blocks = parseConflictBlocks(text);
  return blocks.length;
}

export function toFileDetails(
  file: WorktreeConflictStoredFile,
): WorktreeConflictFileDetails {
  const summary = buildStoredSummaryFields(file);
  const currentText = currentTextOf(file);
  const blocks =
    file.autoMerged || file.binary || file.conflictType === 'modify/delete' || file.conflictType === 'delete/modify'
      ? []
      : parseConflictBlocks(currentText ?? file.result ?? '');
  return {
    ...summary,
    base: file.base,
    ours: file.ours,
    theirs: file.theirs,
    result: currentText,
    baseExists: file.baseExists,
    oursExists: file.oursExists,
    theirsExists: file.theirsExists,
    resultExists: file.resultExists,
    baseBlob: file.baseBlob,
    oursBlob: file.oursBlob,
    theirsBlob: file.theirsBlob,
    baseMode: file.baseMode,
    oursMode: file.oursMode,
    theirsMode: file.theirsMode,
    blocks,
    ...(file.nonConflicting ? { nonConflicting: file.nonConflicting } : {}),
    ...(file.maxBytes !== undefined ? { maxBytes: file.maxBytes } : {}),
  };
}

export function toConflictSummary(state: WorktreeConflictState): WorktreeConflictSummary {
  const files = state.files.map(buildStoredSummaryFields);
  const conflictFiles = files.filter((file) => !file.autoMerged);
  const resolvedFiles = conflictFiles.filter((file) => file.status === 'resolved').length;
  const conflictCount = conflictFiles.reduce((sum, file) => sum + (file.conflictCount ?? 0), 0);
  const totalConflicts = conflictFiles.reduce(
    (sum, file) => sum + (file.totalConflicts ?? file.conflictCount ?? 0),
    0,
  );
  return {
    conflictId: state.conflictId,
    sessionId: state.sessionId,
    projectId: state.projectId ?? null,
    branch: state.branch,
    baseBranch: state.baseBranch,
    expectedHead: state.expectedHead,
    branchHead: state.branchHead,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    files,
    conflictCount,
    totalConflicts,
    totalFiles: conflictFiles.length,
    resolvedFiles,
    unresolvedFiles: conflictFiles.length - resolvedFiles,
  };
}

export async function createWorktreeConflictState(
  input: CreateConflictInput,
): Promise<{ state: WorktreeConflictState; summary: WorktreeConflictSummary }> {
  const repoRoot = input.repoRoot;
  const branchRef = `refs/heads/${input.branch}`;
  const branchHead = input.branchHead ?? (await runGitText(['rev-parse', branchRef], repoRoot)).trim();
  const oursRef = input.oursRef ?? input.expectedHead;
  const theirsRef = input.theirsRef ?? branchRef;
  let mergeBase = input.mergeBase === undefined ? null : input.mergeBase;
  if (input.mergeBase === undefined) {
    mergeBase = await runGitText(['merge-base', input.expectedHead, branchRef], repoRoot, {
      allowFailure: true,
    })
      .then((value) => value.trim())
      .catch(() => '');
    if (!mergeBase) mergeBase = null;
  }

  const changedInAutoTree = new Set<string>();
  if (input.autoTree) {
    const diffOutput = await runGitText(
      [
        'diff-tree',
        '--no-commit-id',
        '--no-renames',
        '-r',
        '--name-only',
        '-z',
        input.expectedHead,
        input.autoTree,
      ],
      repoRoot,
      { allowFailure: true },
    ).catch(() => '');
    for (const name of diffOutput.split('\0')) {
      if (name) changedInAutoTree.add(name);
    }
  }

  const conflictPaths = Array.from(new Set(input.conflicts)).filter(Boolean);
  const conflictSet = new Set(conflictPaths);
  const files: WorktreeConflictStoredFile[] = [];

  for (const filePath of conflictPaths) {
    const oursEntry = await lsTree(repoRoot, oursRef, filePath);
    const theirsEntry = await lsTree(repoRoot, theirsRef, filePath);
    const baseEntry = mergeBase ? await lsTree(repoRoot, mergeBase, filePath) : null;

    const oursBuffer =
      oursEntry && oursEntry.type === 'blob' ? await catFile(repoRoot, oursEntry.hash) : null;
    const theirsBuffer =
      theirsEntry && theirsEntry.type === 'blob'
        ? await catFile(repoRoot, theirsEntry.hash)
        : null;
    const baseBuffer =
      baseEntry && baseEntry.type === 'blob' ? await catFile(repoRoot, baseEntry.hash) : null;

    const oursSide = decodeSide(oursBuffer);
    const theirsSide = decodeSide(theirsBuffer);
    const baseSide = decodeSide(baseBuffer);

    const oursExists = Boolean(oursEntry && oursEntry.type === 'blob');
    const theirsExists = Boolean(theirsEntry && theirsEntry.type === 'blob');
    const baseExists = Boolean(baseEntry && baseEntry.type === 'blob');

    const binary = oursSide.binary || theirsSide.binary || baseSide.binary;
    let conflictType: WorktreeConflictType;
    if (binary) {
      conflictType = 'binary';
    } else if (!baseExists && oursExists && theirsExists) {
      conflictType = 'add/add';
    } else if (oursExists && !theirsExists && baseExists) {
      conflictType = 'modify/delete';
    } else if (!oursExists && theirsExists && baseExists) {
      conflictType = 'delete/modify';
    } else if (!oursExists && theirsExists && !baseExists) {
      conflictType = 'add/add';
    } else if (oursExists && !theirsExists && !baseExists) {
      conflictType = 'modify/delete';
    } else {
      conflictType = 'content';
    }

    const truncated = oursSide.truncated || theirsSide.truncated || baseSide.truncated;
    const common = {
      path: filePath,
      conflictType,
      autoMerged: false,
      status: 'unresolved' as const,
      binary,
      truncated,
      baseDeleted: !baseExists,
      oursDeleted: !oursExists,
      theirsDeleted: !theirsExists,
      baseExists,
      oursExists,
      theirsExists,
      base: baseExists ? baseSide.text : null,
      ours: oursExists ? oursSide.text : null,
      theirs: theirsExists ? theirsSide.text : null,
      baseBlob: baseEntry?.hash ?? null,
      oursBlob: oursEntry?.hash ?? null,
      theirsBlob: theirsEntry?.hash ?? null,
      baseMode: baseEntry?.mode ?? null,
      oursMode: oursEntry?.mode ?? null,
      theirsMode: theirsEntry?.mode ?? null,
      maxBytes: CONFLICT_MAX_FILE_BYTES,
    };

    if (conflictType === 'binary') {
      const blocks: WorktreeConflictBlock[] = [];
      files.push({
        ...common,
        result: null,
        resultExists: oursExists || theirsExists,
        blocks,
        totalConflicts: 1,
        conflictCount: 1,
        remainingConflicts: 1,
        nonConflicting: undefined,
      });
      continue;
    }

    if (conflictType === 'modify/delete' || conflictType === 'delete/modify') {
      const result = oursExists ? (oursSide.text ?? null) : (theirsSide.text ?? null);
      files.push({
        ...common,
        result,
        resultExists: oursExists || theirsExists,
        blocks: [],
        totalConflicts: 1,
        conflictCount: 1,
        remainingConflicts: 1,
        nonConflicting: undefined,
      });
      continue;
    }

    const baseText = baseExists ? (baseSide.text ?? '') : '';
    const oursText = oursExists ? (oursSide.text ?? '') : '';
    const theirsText = theirsExists ? (theirsSide.text ?? '') : '';
    let result = '';
    let variantOurs: string | null = null;
    let variantTheirs: string | null = null;
    let baseTexts: string[] = [];
    try {
      const merged = await mergeText(
        baseText,
        oursText,
        theirsText,
        input.baseBranch,
        input.branch,
      );
      result = merged.result;
      variantOurs = merged.variantOurs;
      variantTheirs = merged.variantTheirs;
      baseTexts = merged.baseTexts;
    } catch {
      result = renderConflictMarker(oursText, theirsText, input.baseBranch, input.branch);
      variantOurs = result;
      variantTheirs = result;
      baseTexts = [baseText];
    }
    let blocks = parseConflictBlocks(result);
    if (blocks.length === 0 && oursText !== theirsText) {
      result = renderConflictMarker(oursText, theirsText, input.baseBranch, input.branch);
      variantOurs = result;
      variantTheirs = result;
      baseTexts = [baseText];
      blocks = parseConflictBlocks(result);
    }
    blocks = blocks.map((block, index) => ({
      ...block,
      ...(baseTexts[index] !== undefined ? { base: baseTexts[index] } : {}),
    }));
    const totalConflicts = blocks.length || 1;
    files.push({
      ...common,
      result,
      resultExists: true,
      blocks,
      totalConflicts,
      conflictCount: totalConflicts,
      remainingConflicts: totalConflicts,
      nonConflicting: {
        ours: variantOurs,
        theirs: variantTheirs,
      },
    });
  }

  for (const filePath of changedInAutoTree) {
    if (conflictSet.has(filePath)) continue;
    files.push({
      path: filePath,
      conflictType: 'content',
      autoMerged: true,
      status: 'resolved',
      binary: false,
      truncated: false,
      baseDeleted: false,
      oursDeleted: false,
      theirsDeleted: false,
      baseExists: false,
      oursExists: false,
      theirsExists: false,
      base: null,
      ours: null,
      theirs: null,
      result: null,
      resultExists: true,
      baseBlob: null,
      oursBlob: null,
      theirsBlob: null,
      baseMode: null,
      oursMode: null,
      theirsMode: null,
      blocks: [],
      totalConflicts: 0,
      conflictCount: 0,
      remainingConflicts: 0,
      hasDraft: false,
      draftSavedAt: null,
      resolvedChoice: null,
    });
  }

  const now = new Date().toISOString();
  const state: WorktreeConflictState = {
    conflictId: `conflict-${Date.now()}-${randomUUID().slice(0, 8)}`,
    sessionId: input.sessionId,
    projectId: input.projectId ?? null,
    projectPath: path.resolve(input.projectPath),
    branch: input.branch,
    baseBranch: input.baseBranch,
    expectedHead: input.expectedHead,
    branchHead,
    mergeBase,
    worktreePath: input.worktreePath ?? null,
    commitMessage: input.commitMessage,
    createdAt: now,
    updatedAt: now,
    files,
    ...(input.kind ? { kind: input.kind } : {}),
    ...(input.targetCommit ? { targetCommit: input.targetCommit } : {}),
    ...(input.workingCopySnapshot ? { workingCopySnapshot: input.workingCopySnapshot } : {}),
  };
  if (!input.skipSave) {
    await input.store.save(state);
  }
  return { state, summary: toConflictSummary(state) };
}

/**
 * Применяет сохранение черновика/решения файла к состоянию конфликта.
 * Возвращает обновлённый файл; состояние уже сохранено в store.
 */
export async function saveConflictFile(
  store: ConflictStore,
  state: WorktreeConflictState,
  input: {
    path: string;
    content?: string;
    deleted?: boolean;
    resolved?: boolean;
    choice?: 'ours' | 'theirs' | 'delete';
  },
): Promise<{ state: WorktreeConflictState; file: WorktreeConflictStoredFile }> {
  const file = state.files.find((item) => item.path === input.path);
  if (!file) {
    throw new Error(`Файл не найден в конфликте: ${input.path}`);
  }
  if (file.autoMerged) {
    throw new Error(`Файл не является конфликтным: ${input.path}`);
  }
  const now = new Date().toISOString();
  const hasContent = typeof input.content === 'string';
  const hasDeleted = typeof input.deleted === 'boolean';
  if (hasContent) {
    file.draftContent = input.content as string;
    file.draftDeleted = false;
    file.hasDraft = true;
    file.draftSavedAt = now;
    file.resultExists = true;
  } else if (hasDeleted) {
    file.draftDeleted = input.deleted === true;
    file.hasDraft = true;
    file.draftSavedAt = now;
    if (input.deleted === true) {
      file.draftContent = null;
      file.resultExists = false;
    }
  }
  if (input.choice) {
    file.resolvedChoice = input.choice;
    file.hasDraft = true;
    file.draftSavedAt = now;
    if (input.choice === 'delete') {
      file.draftDeleted = true;
      file.draftContent = null;
      file.resultExists = false;
    } else {
      const sideText = input.choice === 'ours' ? file.ours : file.theirs;
      const sideExists = input.choice === 'ours' ? file.oursExists : file.theirsExists;
      file.draftContent = sideExists && !file.binary ? (sideText ?? '') : null;
      file.draftDeleted = !sideExists;
      file.resultExists = sideExists;
    }
  }
  if (input.resolved !== undefined) {
    file.status = input.resolved ? 'resolved' : 'unresolved';
  }
  // Для текстовых файлов обновляем список оставшихся блоков по текущему тексту.
  if (!file.binary && file.conflictType !== 'modify/delete' && file.conflictType !== 'delete/modify') {
    const currentText = currentTextOf(file) ?? '';
    const blocks = parseConflictBlocks(currentText);
    const baseBefore = input.resolved === true ? [] : blocks;
    const total = file.totalConflicts ?? file.blocks.length;
    file.blocks = baseBefore.map((block, index) => ({
      ...block,
      id: `block-${index}`,
      index,
      ...(block.base !== undefined ? {} : {}),
    }));
    if (input.resolved === undefined && blocks.length === 0 && total > 0) {
      // Пользователь вручную убрал все маркеры — файл считается разрешённым.
      file.status = 'resolved';
    } else if (input.resolved === undefined && blocks.length > 0) {
      file.status = 'unresolved';
    }
  } else if (input.choice && input.resolved === undefined) {
    file.status = 'resolved';
  }
  file.conflictCount = computeRemainingConflicts(file);
  file.remainingConflicts = file.conflictCount;
  state.updatedAt = now;
  await store.save(state);
  return { state, file };
}
