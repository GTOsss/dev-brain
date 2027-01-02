import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildMergeErrorBody } from './worktree-merge.exception';
import { ConflictStore, createWorktreeConflictState } from './worktree-conflict';
import {
  commitTreeObject,
  createWorkingTreeSnapshot,
  materializeTreeWithIndex,
  removeSnapshotRef,
} from './worktree-snapshot';
import type {
  WorktreeConflictState,
  WorktreeMergeErrorBody,
  WorktreeMergeErrorCode,
  WorktreeMergeJob,
  WorktreeMergeJobStage,
  WorktreeMergeJobStep,
  WorktreeMergeResult,
} from './worktree.types';

export interface GitExecError extends Error {
  code?: string | number | null;
  stdout?: string;
  stderr?: string;
}

export const GIT_TIMEOUT_MS = 30000;
export const MERGE_TIMEOUT_MS = 60000;
const MAX_GIT_OUTPUT_BYTES = 16 * 1024 * 1024;

export function describeGitError(error: unknown): string {
  if (error && typeof error === 'object') {
    const execError = error as GitExecError;
    const stderr = (execError.stderr ?? '').trim();
    const stdout = (execError.stdout ?? '').trim();
    if (stderr || stdout) return [stderr, stdout].filter(Boolean).join('\n');
    if (execError.message) return execError.message.replace(/^Command failed: git\s*/, '');
  }
  return 'Не удалось выполнить команду git';
}

export function execGit(
  args: string[],
  cwd: string,
  timeoutMs = GIT_TIMEOUT_MS,
  extraEnv?: NodeJS.ProcessEnv,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd,
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
          ...(extraEnv ?? {}),
        },
        maxBuffer: MAX_GIT_OUTPUT_BYTES,
        timeout: timeoutMs,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          const execError = error as GitExecError;
          execError.stdout = String(stdout ?? '');
          execError.stderr = String(stderr ?? '');
          reject(execError);
          return;
        }
        resolve(String(stdout ?? ''));
      },
    );
  });
}

export function execGitBuffer(
  args: string[],
  cwd: string,
  input: Buffer | string,
  timeoutMs = GIT_TIMEOUT_MS,
  extraEnv?: NodeJS.ProcessEnv,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      {
        cwd,
        encoding: 'buffer',
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
          ...(extraEnv ?? {}),
        },
        maxBuffer: MAX_GIT_OUTPUT_BYTES,
        timeout: timeoutMs,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          const execError = error as GitExecError;
          execError.stdout = String(stdout ?? '');
          execError.stderr = String(stderr ?? '');
          reject(execError);
          return;
        }
        resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout ?? '')));
      },
    );
    if (child.stdin) {
      child.stdin.end(input);
    }
  });
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export class MergeJobError extends Error {
  readonly code: WorktreeMergeErrorCode;
  readonly details?: unknown;
  readonly stage?: string;
  readonly recoverable: boolean;
  readonly stderr?: string;
  readonly jobId?: string;

  constructor(
    code: WorktreeMergeErrorCode,
    message: string,
    options: {
      details?: unknown;
      stage?: string;
      recoverable?: boolean;
      stderr?: string;
      jobId?: string;
    } = {},
  ) {
    super(message);
    this.name = 'MergeJobError';
    this.code = code;
    this.details = options.details;
    this.stage = options.stage;
    this.recoverable = options.recoverable !== false;
    this.stderr = options.stderr;
    this.jobId = options.jobId;
  }
}

export function isTerminalStage(stage: WorktreeMergeJobStage | string | null | undefined): boolean {
  return stage === 'done' || stage === 'failed';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseNullSeparated(output: string): string[] {
  return output.split('\0').filter((entry) => entry.length > 0);
}

function parseStatusPaths(output: string): string[] {
  const paths: string[] = [];
  for (const entry of output.split('\0')) {
    if (entry.length < 4) continue;
    const filePath = entry.slice(3);
    if (filePath) paths.push(filePath);
  }
  return paths;
}

function formatPathList(paths: string[], max = 5): string {
  const shown = paths.slice(0, max).join(', ');
  return paths.length > max ? `${shown} и ещё ${paths.length - max}` : shown;
}

export async function refExists(ref: string, cwd: string): Promise<boolean> {
  return execGit(['rev-parse', '--verify', '--quiet', ref], cwd)
    .then(() => true)
    .catch(() => false);
}

export async function revParse(ref: string, cwd: string): Promise<string | null> {
  try {
    return (await execGit(['rev-parse', ref], cwd)).trim() || null;
  } catch {
    return null;
  }
}

async function countCommitsNotIn(ref: string, baseRef: string, cwd: string): Promise<number> {
  const output = await execGit(['rev-list', '--count', ref, `^${baseRef}`], cwd);
  return Number(output.trim());
}

export async function resolveRepoRoot(projectPath: string): Promise<string> {
  try {
    return (await execGit(['rev-parse', '--show-toplevel'], projectPath)).trim() || projectPath;
  } catch {
    return projectPath;
  }
}

async function listWorkingTreePaths(repoRoot: string): Promise<string[]> {
  const output = await execGit(
    ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'],
    repoRoot,
  );
  return [...new Set(parseStatusPaths(output))].sort();
}

async function listBranchChangedPaths(repoRoot: string, branchRef: string): Promise<Set<string>> {
  let base = '';
  try {
    base = (await execGit(['merge-base', 'HEAD', branchRef], repoRoot)).trim();
  } catch {
    base = '';
  }
  const range = base ? [base, branchRef] : ['HEAD', branchRef];
  try {
    const output = await execGit(
      ['diff', '--name-only', '-z', '--no-renames', ...range],
      repoRoot,
    );
    return new Set(parseNullSeparated(output));
  } catch {
    return new Set();
  }
}

async function clearSquashMessage(repoRoot: string): Promise<void> {
  try {
    const gitPath = await execGit(['rev-parse', '--git-path', 'SQUASH_MSG'], repoRoot);
    const target = path.resolve(repoRoot, gitPath.trim());
    await fs.rm(target, { force: true }).catch(() => undefined);
  } catch {
    // ignore
  }
}

/** Возвращает правки пользователя из stash поверх текущего HEAD. */
export async function restoreStashIfPresent(
  repoRoot: string,
  stashRef: string | null | undefined,
): Promise<{ ok: true; skipped?: boolean } | { ok: false; error: string }> {
  if (!stashRef) return { ok: true, skipped: true };
  let hashes: string[] = [];
  try {
    const list = await execGit(['stash', 'list', '--format=%H'], repoRoot);
    hashes = list
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    hashes = [];
  }
  // Stash уже возвращён (например, процесс упал после pop, но до записи журнала).
  if (!hashes.includes(stashRef)) return { ok: true, skipped: true };
  const selector = hashes[0] === stashRef ? 'stash@{0}' : stashRef;
  try {
    await execGit(['stash', 'pop', '--index', selector], repoRoot, MERGE_TIMEOUT_MS);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: describeGitError(error) };
  }
}

async function findStashByMessage(repoRoot: string, branch: string): Promise<string | null> {
  try {
    const output = await execGit(['stash', 'list', '--format=%H%x09%gs'], repoRoot);
    const needle = `squash-мержем ${branch}`;
    for (const line of output.split(/\r?\n/)) {
      const [hash, ...rest] = line.split('\t');
      if (hash && rest.join('\t').includes(needle)) return hash.trim();
    }
  } catch {
    // ignore
  }
  return null;
}

async function ensureGitExcludeEntries(repoRoot: string, entries: string[]): Promise<void> {
  if (entries.length === 0) return;
  try {
    const gitPath = await execGit(['rev-parse', '--git-path', 'info/exclude'], repoRoot);
    const excludeFile = path.resolve(repoRoot, gitPath.trim());
    let content = '';
    try {
      content = await fs.readFile(excludeFile, 'utf8');
    } catch {
      content = '';
    }
    const lines = content.split(/\r?\n/).map((line) => line.trim());
    const missing = entries.filter(
      (entry) =>
        !lines.includes(entry) && !lines.includes(entry.replace(/\/$/, '')),
    );
    if (missing.length === 0) return;
    await fs.mkdir(path.dirname(excludeFile), { recursive: true });
    const prefix = content && !content.endsWith('\n') ? `${content}\n` : content;
    await fs.writeFile(excludeFile, `${prefix}${missing.join('\n')}\n`, 'utf8');
  } catch {
    // Исключения в .git/info/exclude не критичны для мержа.
  }
}

async function ensureDevBrainExcluded(repoRoot: string): Promise<void> {
  await ensureGitExcludeEntries(repoRoot, ['.dev-brain/']);
}

/**
 * Паттерны `.git/info/exclude` для собственных merge-каталогов приложения
 * (`DATA_DIR/merge-jobs`, `merge-batches`, `merge-conflicts`), если `DATA_DIR`
 * находится внутри вмерживаемого репозитория. Нужны, чтобы legacy-путь мержа
 * (без `baseSnapshot`) не забирал job/lock/batch/conflict-файлы в
 * `git stash push --include-untracked` и не считал их правками пользователя.
 */
export function mergeDataExcludeEntries(
  repoRoot: string,
  dataDir: string | null | undefined,
): string[] {
  if (!dataDir) return [];
  const root = path.resolve(repoRoot);
  const resolvedData = path.resolve(dataDir);
  const relative = path.relative(root, resolvedData);
  if (
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return [];
  }
  const base = relative ? `${relative.split(path.sep).join('/')}/` : '';
  return ['merge-jobs', 'merge-batches', 'merge-conflicts'].map(
    (name) => `${base}${name}/`,
  );
}

export async function ensureMergeDataExcluded(
  repoRoot: string,
  dataDir: string | null | undefined,
): Promise<void> {
  const entries = mergeDataExcludeEntries(repoRoot, dataDir);
  if (entries.length === 0) return;
  await ensureGitExcludeEntries(repoRoot, entries);
}

export async function appendWorktreeMergeLog(
  projectPath: string,
  record: Record<string, unknown>,
): Promise<void> {
  try {
    const repoRoot = await resolveRepoRoot(projectPath);
    // Служебный лог/настройки в `.dev-brain` не должны становиться
    // незакоммиченными правками пользователя в git status.
    await ensureDevBrainExcluded(repoRoot);
    const logDir = path.join(projectPath, '.dev-brain', 'logs');
    await fs.mkdir(logDir, { recursive: true });
    await fs.appendFile(
      path.join(logDir, 'worktree-merge.log'),
      `${JSON.stringify(record)}\n`,
      'utf8',
    );
  } catch {
    // Логирование не должно ломать мерж.
  }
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

export async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
  );
  await fs.writeFile(tmpPath, JSON.stringify(value, null, 2), 'utf8');
  let lastError: unknown = null;
  // Сначала пытаемся атомарно заменить файл без удаления целевого: так читатель
  // не видит окно отсутствия job-файла (особенно на Windows, где rename поверх
  // существующего файла может временно падать из-за занятости/антивируса).
  for (let attempt = 0; attempt <= ATOMIC_RENAME_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      await fs.rename(tmpPath, filePath);
      return;
    } catch (error) {
      lastError = error;
      if (!isRetryableRenameError(error)) break;
      const delay = ATOMIC_RENAME_RETRY_DELAYS_MS[attempt];
      if (delay === undefined) break;
      await sleep(delay);
    }
  }
  if (!isRetryableRenameError(lastError)) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw lastError;
  }
  // Последний шанс, если повторный rename так и не прошёл: удаляем целевой
  // файл и сразу переименовываем. Окно отсутствия файла сведено к минимуму.
  await fs.rm(filePath, { force: true }).catch(() => undefined);
  try {
    await fs.rename(tmpPath, filePath);
  } catch (error) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function readJsonFile<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function stashUserChanges(
  repoRoot: string,
  branch: string,
): Promise<{ ref: string; message: string }> {
  const message = `dev-brain: правки основной папки перед squash-мержем ${branch}`;
  try {
    await execGit(
      ['stash', 'push', '--include-untracked', '--message', message],
      repoRoot,
      MERGE_TIMEOUT_MS,
    );
    const ref = (
      await execGit(['rev-parse', '--verify', '--quiet', 'refs/stash'], repoRoot)
    ).trim();
    if (!ref) throw new Error('stash не создан');
    return { ref, message };
  } catch (error) {
    throw new MergeJobError(
      'GIT_ERROR',
      `Не удалось сохранить незакоммиченные изменения основной папки: ${describeGitError(error)}`,
      { stage: 'prepared', details: { stderr: describeGitError(error) }, stderr: describeGitError(error) },
    );
  }
}

export interface MergeTreeSuccess {
  kind: 'tree';
  tree: string;
}
export interface MergeTreeConflict {
  kind: 'conflict';
  conflicts: string[];
  output: string;
  tree?: string | null;
}
export interface MergeTreeUnsupported {
  kind: 'unsupported';
}

async function runMergeTreeCommand(
  repoRoot: string,
  args: string[],
): Promise<MergeTreeSuccess | MergeTreeConflict | MergeTreeUnsupported> {
  try {
    const output = await execGit(args, repoRoot, MERGE_TIMEOUT_MS);
    const tree = output.split('\0')[0]?.trim() ?? '';
    if (!tree) {
      throw new MergeJobError('GIT_ERROR', 'git merge-tree не вернул дерево слияния', {
        stage: 'squashed',
      });
    }
    return { kind: 'tree', tree };
  } catch (error) {
    if (error instanceof MergeJobError) throw error;
    const execError = error as GitExecError;
    const stderr = (execError.stderr ?? '').trim();
    const stdout = (execError.stdout ?? '').trim();
    const code = typeof execError.code === 'number' ? execError.code : null;
    if (code === 129 || /unknown option|usage:\s*git merge-tree/i.test(stderr)) {
      return { kind: 'unsupported' };
    }
    if (code === 1 || stdout.length > 0) {
      // `git merge-tree --write-tree -z` выводит: <tree>\0<path1>\0<path2>\0\0<инфо...>.
      // Список конфликтных путей заканчивается пустым токеном; дальше идут
      // человекочитаемые сообщения Auto-merging/CONFLICT (не пути).
      const rawTokens = (execError.stdout ?? '').split('\0');
      const tree = rawTokens[0]?.trim() || null;
      const conflicts: string[] = [];
      for (let index = 1; index < rawTokens.length; index += 1) {
        const token = rawTokens[index];
        if (!token) break;
        const value = token.trim();
        if (value) conflicts.push(value);
      }
      return {
        kind: 'conflict',
        conflicts,
        output: [stderr, stdout].filter(Boolean).join('\n'),
        tree,
      };
    }
    throw new MergeJobError(
      'GIT_ERROR',
      `Не удалось вычислить результат слияния: ${describeGitError(error)}`,
      {
        stage: 'squashed',
        details: { stderr: describeGitError(error) },
        stderr: describeGitError(error),
      },
    );
  }
}

export async function tryMergeTree(
  repoRoot: string,
  expectedHead: string,
  branchRef: string,
): Promise<MergeTreeSuccess | MergeTreeConflict | MergeTreeUnsupported> {
  return runMergeTreeCommand(repoRoot, [
    'merge-tree',
    '--write-tree',
    '--name-only',
    '-z',
    expectedHead,
    branchRef,
  ]);
}

/**
 * `git merge-tree --write-tree` с явной общей базой. Если git не поддерживает
 * `--merge-base`, создаём синтетический коммит с деревом ours и родителем base
 * (merge-base с theirs становится base) и используем обычный merge-tree.
 */
export async function tryMergeTreeWithBase(
  repoRoot: string,
  baseRef: string | null,
  oursRef: string,
  theirsRef: string,
): Promise<MergeTreeSuccess | MergeTreeConflict | MergeTreeUnsupported> {
  if (!baseRef) return tryMergeTree(repoRoot, oursRef, theirsRef);
  const direct = await runMergeTreeCommand(repoRoot, [
    'merge-tree',
    '--write-tree',
    '--name-only',
    '-z',
    `--merge-base=${baseRef}`,
    oursRef,
    theirsRef,
  ]);
  if (direct.kind !== 'unsupported') return direct;
  const oursTree = (await execGit(['rev-parse', `${oursRef}^{tree}`], repoRoot)).trim();
  if (!oursTree) {
    throw new MergeJobError('GIT_ERROR', 'Не удалось получить дерево для слияния', {
      stage: 'squashed',
    });
  }
  const synthetic = await commitTreeObject(
    repoRoot,
    oursTree,
    baseRef,
    'dev-brain: merge-tree base adapter',
  );
  return tryMergeTree(repoRoot, synthetic, theirsRef);
}

export interface ExecuteMergeOptions {
  /** Писать ли итоговую запись в `.dev-brain/logs/worktree-merge.log`. */
  log?: boolean;
  /** Хранилище активных разрешений конфликтов (есть в detached worker). */
  conflictStore?: ConflictStore;
  /** `DATA_DIR` приложения: его merge-каталоги исключаются из stash, если лежат в репозитории. */
  dataDir?: string;
}

async function persistConflictOnConflict(
  store: ConflictStore | undefined,
  params: {
    repoRoot: string;
    projectPath: string;
    projectId?: string | null;
    sessionId: string;
    branch: string;
    baseBranch: string;
    expectedHead: string;
    branchHead?: string | null;
    worktreePath?: string | null;
    commitMessage: string;
    conflicts: string[];
    autoTree?: string | null;
    mergeBase?: string | null;
    oursRef?: string | null;
    theirsRef?: string | null;
    kind?: 'branch' | 'working-copy' | null;
    targetCommit?: string | null;
    workingCopySnapshot?: string | null;
    skipSave?: boolean;
  },
): Promise<string | null> {
  if (!store || !params.expectedHead) return null;
  try {
    const { state } = await createWorktreeConflictState({
      store,
      repoRoot: params.repoRoot,
      projectPath: params.projectPath,
      projectId: params.projectId ?? null,
      sessionId: params.sessionId,
      branch: params.branch,
      baseBranch: params.baseBranch,
      expectedHead: params.expectedHead,
      branchHead: params.branchHead ?? null,
      mergeBase: params.mergeBase,
      oursRef: params.oursRef ?? null,
      theirsRef: params.theirsRef ?? null,
      worktreePath: params.worktreePath ?? null,
      commitMessage: params.commitMessage,
      conflicts: params.conflicts,
      autoTree: params.autoTree ?? null,
      kind: params.kind ?? null,
      targetCommit: params.targetCommit ?? null,
      workingCopySnapshot: params.workingCopySnapshot ?? null,
      skipSave: params.skipSave === true,
    });
    return state.conflictId;
  } catch {
    return null;
  }
}

function buildResult(
  jobId: string,
  branch: string,
  commitHash: string | null,
  committedChanges: boolean,
  alreadyMerged: boolean,
): WorktreeMergeResult {
  return {
    merged: true,
    branch,
    commitHash,
    committedChanges,
    alreadyMerged,
    jobId,
  };
}

function buildTerminalLogRecord(
  state: WorktreeMergeJob,
  startedAt: number,
  stderr: string | null,
): Record<string, unknown> {
  return {
    time: new Date().toISOString(),
    jobId: state.jobId,
    sessionId: state.sessionId,
    branch: state.branch,
    baseBranch: state.baseBranch,
    stage: state.stage,
    steps: state.steps,
    durationMs: Math.max(0, Date.now() - startedAt),
    stderr,
    result: state.result,
    error: state.error,
  };
}

/**
 * Мерж для worktree со снимком рабочей копии (`baseSnapshot`): применяет только
 * дельту ветки `S..B` к актуальной основной ветке `H` через
 * `merge-tree --merge-base=S`, проверяет конфликт с текущей рабочей копией `W`
 * и материализует результат без stash (снимки и слияние — только в объектах).
 */
async function executeSnapshotMergeJob(
  job: WorktreeMergeJob,
  onUpdate: (state: WorktreeMergeJob) => Promise<void>,
  options: ExecuteMergeOptions = {},
): Promise<WorktreeMergeJob> {
  const startedAt = Date.parse(job.createdAt) || Date.now();
  const logEnabled = options.log !== false;
  let state: WorktreeMergeJob = { ...job, steps: [...(job.steps ?? [])] };
  const projectPath = path.resolve(job.projectPath);
  const branch = job.branch;
  const branchRef = `refs/heads/${branch}`;
  const snapshotBase = job.baseSnapshot as string;

  const persist = async (
    patch: Partial<WorktreeMergeJob>,
    step?: Omit<WorktreeMergeJobStep, 'at'>,
  ): Promise<void> => {
    const at = new Date().toISOString();
    state = {
      ...state,
      ...patch,
      updatedAt: at,
      steps: step ? [...state.steps, { at, ...step }] : state.steps,
    };
    await onUpdate(state);
  };

  const finishWithLog = async (stderr?: string | null): Promise<WorktreeMergeJob> => {
    if (logEnabled) {
      await appendWorktreeMergeLog(
        projectPath,
        buildTerminalLogRecord(state, startedAt, stderr ?? null),
      );
    }
    return state;
  };

  let committedApplied = false;
  let committedChanges = state.committedChanges === true;
  let expectedHead: string | null = state.expectedHead;
  let repoRoot = projectPath;

  try {
    if (!(await refExists(branchRef, projectPath))) {
      throw new MergeJobError('BRANCH_NOT_FOUND', `Ветка worktree не найдена: ${branch}`, {
        stage: 'prepared',
      });
    }

    // Авто-коммит незакоммиченных изменений worktree.
    let worktreeRoot: string | null = null;
    if (state.worktreePath) {
      try {
        worktreeRoot = (
          await execGit(['rev-parse', '--show-toplevel'], state.worktreePath)
        ).trim();
      } catch {
        worktreeRoot = null;
      }
    }
    if (worktreeRoot) {
      const statusOutput = await execGit(['status', '--porcelain'], worktreeRoot);
      if (statusOutput.trim()) {
        try {
          await execGit(['add', '-A'], worktreeRoot);
          await execGit(['commit', '-m', state.commitMessage], worktreeRoot, MERGE_TIMEOUT_MS);
          committedChanges = true;
          await persist({ committedChanges: true }, { stage: 'prepared', detail: 'worktree auto-commit' });
        } catch (error) {
          throw new MergeJobError(
            'GIT_ERROR',
            `Не удалось закоммитить изменения worktree: ${describeGitError(error)}`,
            {
              stage: 'prepared',
              details: { stderr: describeGitError(error) },
              stderr: describeGitError(error),
            },
          );
        }
      }
    }

    let baseBranch = state.baseBranch;
    if (!baseBranch) {
      try {
        baseBranch = (
          await execGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], projectPath)
        ).trim();
      } catch {
        throw new MergeJobError(
          'BRANCH_MISMATCH',
          'Основной проект находится в detached HEAD — переключитесь на основную ветку',
          { stage: 'prepared' },
        );
      }
    }
    const compareRef = `refs/heads/${baseBranch}`;
    if (!(await refExists(compareRef, projectPath))) {
      throw new MergeJobError(
        'BRANCH_NOT_FOUND',
        `Основная ветка «${baseBranch}» не найдена в репозитории`,
        { stage: 'prepared' },
      );
    }
    let currentBranch: string;
    try {
      currentBranch = (
        await execGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], projectPath)
      ).trim();
    } catch {
      throw new MergeJobError(
        'BRANCH_MISMATCH',
        'Основной проект находится в detached HEAD — переключитесь на основную ветку',
        { stage: 'prepared' },
      );
    }
    if (currentBranch !== baseBranch) {
      throw new MergeJobError(
        'BRANCH_MISMATCH',
        `В основной папке открыта ветка «${currentBranch}», а worktree создан от «${baseBranch}». Переключитесь на «${baseBranch}» и повторите вмерживание`,
        { stage: 'prepared' },
      );
    }

    repoRoot = await resolveRepoRoot(projectPath);
    await ensureMergeDataExcluded(repoRoot, options.dataDir);
    expectedHead = await revParse(compareRef, repoRoot);
    if (!expectedHead) {
      throw new MergeJobError('GIT_ERROR', 'Не удалось определить HEAD основной ветки', {
        stage: 'prepared',
      });
    }
    await persist(
      { baseBranch, expectedHead },
      { stage: 'prepared', detail: `expectedHead ${expectedHead.slice(0, 12)}` },
    );

    const snapshotCommit = await revParse(snapshotBase, repoRoot);
    if (!snapshotCommit) {
      throw new MergeJobError(
        'GIT_ERROR',
        'Снимок рабочей копии для worktree не найден',
        { stage: 'prepared' },
      );
    }
    const branchHead = await revParse(branchRef, repoRoot);
    if (!branchHead) {
      throw new MergeJobError('BRANCH_NOT_FOUND', `Ветка worktree не найдена: ${branch}`, {
        stage: 'prepared',
      });
    }

    // Работы нет: ветка всё ещё на снимке или её дерево совпадает со снимком.
    const pendingWork = await countCommitsNotIn(branchRef, snapshotCommit, repoRoot).catch(() => 1);
    const branchTree = (await execGit(['rev-parse', `${branchRef}^{tree}`], repoRoot)).trim();
    const snapshotTree = (
      await execGit(['rev-parse', `${snapshotCommit}^{tree}`], repoRoot)
    ).trim();
    if (pendingWork === 0 || branchTree === snapshotTree) {
      const commitHash = await revParse(compareRef, repoRoot);
      const result = buildResult(state.jobId, branch, commitHash, committedChanges, true);
      await persist(
        { baseBranch, stage: 'done', result, error: null },
        { stage: 'done', detail: 'already merged (no work)' },
      );
      await removeSnapshotRef(repoRoot, state.sessionId).catch(() => undefined);
      return await finishWithLog(null);
    }

    const mergeTree = await tryMergeTreeWithBase(
      repoRoot,
      snapshotCommit,
      expectedHead,
      branchRef,
    );
    if (mergeTree.kind === 'unsupported') {
      throw new MergeJobError(
        'GIT_ERROR',
        'git merge-tree недоступен для сборки результата слияния — обновите git',
        { stage: 'squashed' },
      );
    }
    if (mergeTree.kind === 'conflict') {
      const conflictSuffix = mergeTree.conflicts.length
        ? ` (${formatPathList(mergeTree.conflicts)})`
        : '';
      const conflictId = await persistConflictOnConflict(options.conflictStore, {
        repoRoot,
        projectPath,
        projectId: state.projectId ?? null,
        sessionId: state.sessionId,
        branch,
        baseBranch,
        expectedHead,
        branchHead,
        mergeBase: snapshotCommit,
        worktreePath: state.worktreePath,
        commitMessage: state.commitMessage,
        conflicts: mergeTree.conflicts,
        autoTree: mergeTree.tree ?? null,
        kind: 'branch',
      });
      throw new MergeJobError(
        'CONFLICT',
        `Не удалось вмержить ветку ${branch}: конфликт изменений с основной веткой${conflictSuffix}`,
        {
          stage: 'squashed',
          details: {
            conflicts: mergeTree.conflicts,
            ...(conflictId ? { conflictId } : {}),
            stderr: mergeTree.output,
          },
          stderr: mergeTree.output,
        },
      );
    }

    const tree = mergeTree.tree;
    const headTree = (await execGit(['rev-parse', `${expectedHead}^{tree}`], repoRoot)).trim();
    if (tree === headTree) {
      const result = buildResult(state.jobId, branch, expectedHead, committedChanges, true);
      await persist(
        { stage: 'done', result, error: null },
        { stage: 'done', detail: 'already merged (same tree)' },
      );
      await removeSnapshotRef(repoRoot, state.sessionId).catch(() => undefined);
      return await finishWithLog(null);
    }

    const newCommit = await commitTreeObject(
      repoRoot,
      tree,
      expectedHead,
      state.commitMessage,
    );
    await persist(
      { newCommit, stage: 'squashed' },
      { stage: 'squashed', detail: 'merge-tree (snapshot delta)' },
    );

    // Проверяем текущую рабочую копию пользователя (включая правки,
    // сделанные во время работы агента): снимок W от H и 3-way с C.
    let resultTree = tree;
    const working = await createWorkingTreeSnapshot(repoRoot, {
      parent: expectedHead,
      commit: true,
      message: `dev-brain: рабочая копия основной папки перед мержем ${branch}`,
    });
    if (working.changed && working.commit) {
      const wcMerge = await tryMergeTree(repoRoot, working.commit, newCommit);
      if (wcMerge.kind === 'unsupported') {
        throw new MergeJobError(
          'GIT_ERROR',
          'git merge-tree недоступен для проверки рабочей копии — обновите git',
          { stage: 'squashed' },
        );
      }
      if (wcMerge.kind === 'conflict') {
        const conflictSuffix = wcMerge.conflicts.length
          ? ` (${formatPathList(wcMerge.conflicts)})`
          : '';
        const conflictId = await persistConflictOnConflict(options.conflictStore, {
          repoRoot,
          projectPath,
          projectId: state.projectId ?? null,
          sessionId: state.sessionId,
          branch,
          baseBranch,
          expectedHead,
          branchHead,
          mergeBase: expectedHead,
          oursRef: working.commit,
          theirsRef: newCommit,
          worktreePath: state.worktreePath,
          commitMessage: state.commitMessage,
          conflicts: wcMerge.conflicts,
          autoTree: wcMerge.tree ?? null,
          kind: 'working-copy',
          targetCommit: newCommit,
          workingCopySnapshot: working.commit,
        });
        throw new MergeJobError(
          'CONFLICT',
          `Не удалось вмержить ветку ${branch}: конфликт изменений с незакоммиченными правками основной папки${conflictSuffix}`,
          {
            stage: 'squashed',
            details: {
              conflicts: wcMerge.conflicts,
              ...(conflictId ? { conflictId } : {}),
              workingCopyConflict: true,
              stderr: wcMerge.output,
            },
            stderr: wcMerge.output,
          },
        );
      }
      resultTree = wcMerge.tree;
    }
    await persist(
      { workingTree: resultTree },
      { stage: 'squashed', detail: 'working copy checked' },
    );

    try {
      await execGit(
        ['update-ref', compareRef, newCommit, expectedHead],
        repoRoot,
        MERGE_TIMEOUT_MS,
      );
    } catch (error) {
      throw new MergeJobError(
        'GIT_ERROR',
        `Не удалось обновить ветку ${baseBranch}: ${describeGitError(error)}`,
        {
          stage: 'squashed',
          details: { stderr: describeGitError(error) },
          stderr: describeGitError(error),
        },
      );
    }
    committedApplied = true;
    await persist({ stage: 'committed' }, { stage: 'committed', detail: newCommit.slice(0, 12) });

    await materializeTreeWithIndex(repoRoot, resultTree, newCommit, expectedHead);
    await clearSquashMessage(repoRoot);
    await removeSnapshotRef(repoRoot, state.sessionId).catch(() => undefined);

    const result = buildResult(state.jobId, branch, newCommit, committedChanges, false);
    await persist({ stage: 'done', result, error: null }, { stage: 'done' });
    return await finishWithLog(null);
  } catch (error) {
    const mergeError =
      error instanceof MergeJobError
        ? error
        : new MergeJobError(
            'GIT_ERROR',
            `Не удалось вмержить ветку ${branch}: ${describeGitError(error)}`,
            {
              stage: state.stage,
              details: { stderr: describeGitError(error) },
              stderr: describeGitError(error),
            },
          );

    if (committedApplied) {
      const errorBody = buildMergeErrorBody(
        {
          code: mergeError.code,
          message: mergeError.message,
          details: mergeError.details,
          stage: 'committed',
          recoverable: true,
        },
        state.jobId,
      );
      await persist(
        { error: errorBody, stage: 'committed' },
        { stage: 'committed', detail: 'completion retry needed', stderr: mergeError.stderr },
      ).catch(() => undefined);
      return state;
    }

    const errorBody = buildMergeErrorBody(
      {
        code: mergeError.code,
        message: mergeError.message,
        details: mergeError.details,
        stage: mergeError.stage ?? state.stage,
        recoverable: mergeError.recoverable,
      },
      state.jobId,
    );
    await persist(
      { stage: 'failed', error: errorBody, result: null },
      { stage: 'failed', detail: errorBody.code },
    );
    return await finishWithLog(mergeError.stderr ?? null);
  }
}

/**
 * Выполняет squash-мерж атомарно: результат собирается в объектах git
 * (`merge-tree`/`commit-tree`), основная ветка обновляется CAS через
 * `update-ref`, затем рабочая копия переводится на новый коммит и возвращается
 * stash пользователя. При любой ошибке до `update-ref` основная папка остаётся
 * нетронутой, а правки пользователя возвращаются из stash.
 *
 * Возвращает итоговое (или незавершённое при ошибке после update-ref) состояние
 * job'а; никогда не бросает ожидаемые ошибки git наружу — они пишутся в `error`.
 */
export async function executeMergeJob(
  job: WorktreeMergeJob,
  onUpdate: (state: WorktreeMergeJob) => Promise<void>,
  options: ExecuteMergeOptions = {},
): Promise<WorktreeMergeJob> {
  if (job.baseSnapshot) {
    return executeSnapshotMergeJob(job, onUpdate, options);
  }
  const startedAt = Date.parse(job.createdAt) || Date.now();
  const logEnabled = options.log !== false;
  let state: WorktreeMergeJob = {
    ...job,
    steps: [...(job.steps ?? [])],
  };
  const projectPath = path.resolve(job.projectPath);
  const branch = job.branch;
  const branchRef = `refs/heads/${branch}`;

  const persist = async (
    patch: Partial<WorktreeMergeJob>,
    step?: Omit<WorktreeMergeJobStep, 'at'>,
  ): Promise<void> => {
    const at = new Date().toISOString();
    state = {
      ...state,
      ...patch,
      updatedAt: at,
      steps: step ? [...state.steps, { at, ...step }] : state.steps,
    };
    await onUpdate(state);
  };

  const finishWithLog = async (stderr?: string | null): Promise<WorktreeMergeJob> => {
    if (logEnabled) {
      await appendWorktreeMergeLog(
        projectPath,
        buildTerminalLogRecord(state, startedAt, stderr ?? null),
      );
    }
    return state;
  };

  let committedApplied = false;
  let usedFallback = false;
  let expectedHead: string | null = state.expectedHead;
  let stashRef: string | null = state.stashRef;
  let stashMessage: string | null = state.stashMessage;
  let committedChanges = state.committedChanges === true;
  let repoRoot = projectPath;

  try {
    if (!(await refExists(branchRef, projectPath))) {
      throw new MergeJobError('BRANCH_NOT_FOUND', `Ветка worktree не найдена: ${branch}`, {
        stage: 'prepared',
      });
    }

    // Авто-коммит незакоммиченных изменений worktree.
    let worktreeRoot: string | null = null;
    if (state.worktreePath) {
      try {
        worktreeRoot = (
          await execGit(['rev-parse', '--show-toplevel'], state.worktreePath)
        ).trim();
      } catch {
        worktreeRoot = null;
      }
    }
    if (worktreeRoot) {
      const statusOutput = await execGit(['status', '--porcelain'], worktreeRoot);
      if (statusOutput.trim()) {
        try {
          await execGit(['add', '-A'], worktreeRoot);
          await execGit(['commit', '-m', state.commitMessage], worktreeRoot, MERGE_TIMEOUT_MS);
          committedChanges = true;
          await persist({ committedChanges: true }, { stage: 'prepared', detail: 'worktree auto-commit' });
        } catch (error) {
          throw new MergeJobError(
            'GIT_ERROR',
            `Не удалось закоммитить изменения worktree: ${describeGitError(error)}`,
            {
              stage: 'prepared',
              details: { stderr: describeGitError(error) },
              stderr: describeGitError(error),
            },
          );
        }
      }
    }

    let baseBranch = state.baseBranch;
    if (!baseBranch) {
      try {
        baseBranch = (
          await execGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], projectPath)
        ).trim();
      } catch {
        throw new MergeJobError(
          'BRANCH_MISMATCH',
          'Основной проект находится в detached HEAD — переключитесь на основную ветку',
          { stage: 'prepared' },
        );
      }
    }
    const compareRef = `refs/heads/${baseBranch}`;
    if (!(await refExists(compareRef, projectPath))) {
      throw new MergeJobError(
        'BRANCH_NOT_FOUND',
        `Основная ветка «${baseBranch}» не найдена в репозитории`,
        { stage: 'prepared' },
      );
    }

    let currentBranch: string;
    try {
      currentBranch = (
        await execGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], projectPath)
      ).trim();
    } catch {
      throw new MergeJobError(
        'BRANCH_MISMATCH',
        'Основной проект находится в detached HEAD — переключитесь на основную ветку',
        { stage: 'prepared' },
      );
    }
    if (currentBranch !== baseBranch) {
      throw new MergeJobError(
        'BRANCH_MISMATCH',
        `В основной папке открыта ветка «${currentBranch}», а worktree создан от «${baseBranch}». Переключитесь на «${baseBranch}» и повторите вмерживание`,
        { stage: 'prepared' },
      );
    }

    const pending = await countCommitsNotIn(branchRef, compareRef, projectPath).catch(() => 1);
    if (pending === 0) {
      const commitHash = await revParse(compareRef, projectPath);
      const result = buildResult(state.jobId, branch, commitHash, committedChanges, true);
      await persist({ baseBranch, stage: 'done', result, error: null }, { stage: 'done', detail: 'already merged' });
      return await finishWithLog(null);
    }

    repoRoot = await resolveRepoRoot(projectPath);
    await ensureMergeDataExcluded(repoRoot, options.dataDir);
    expectedHead = await revParse(compareRef, repoRoot);
    if (!expectedHead) {
      throw new MergeJobError('GIT_ERROR', 'Не удалось определить HEAD основной ветки', {
        stage: 'prepared',
      });
    }
    await persist(
      { baseBranch, expectedHead },
      { stage: 'prepared', detail: `expectedHead ${expectedHead.slice(0, 12)}` },
    );

    let userPaths: string[] = [];
    try {
      userPaths = await listWorkingTreePaths(repoRoot);
    } catch (error) {
      throw new MergeJobError(
        'GIT_ERROR',
        `Не удалось проверить состояние основной папки: ${describeGitError(error)}`,
        {
          stage: 'prepared',
          details: { stderr: describeGitError(error) },
          stderr: describeGitError(error),
        },
      );
    }
    if (userPaths.length > 0) {
      const branchPaths = await listBranchChangedPaths(repoRoot, branchRef);
      const overlapping = userPaths.filter((filePath) => branchPaths.has(filePath));
      if (overlapping.length > 0) {
        throw new MergeJobError(
          'BOARD_DIRTY_CONFLICT',
          `Не удалось вмержить ветку ${branch}: незакоммиченные изменения в основной папке пересекаются с изменениями ветки (${formatPathList(overlapping)}). Закоммитьте, уберите или переименуйте эти изменения и повторите вмерживание`,
          { stage: 'prepared', details: { paths: overlapping } },
        );
      }
      const stash = await stashUserChanges(repoRoot, branch);
      stashRef = stash.ref;
      stashMessage = stash.message;
      await persist({ stashRef, stashMessage }, { stage: 'prepared', detail: 'stash user changes' });
    }

    const commitTree = async (tree: string): Promise<string> => {
      try {
        const output = await execGit(
          ['commit-tree', tree, '-p', expectedHead as string, '-m', state.commitMessage],
          repoRoot,
          MERGE_TIMEOUT_MS,
        );
        const commit = output.trim();
        if (!commit) throw new Error('git commit-tree не вернул коммит');
        return commit;
      } catch (error) {
        throw new MergeJobError(
          'GIT_ERROR',
          `Не удалось создать squash-коммит: ${describeGitError(error)}`,
          {
            stage: 'squashed',
            details: { stderr: describeGitError(error) },
            stderr: describeGitError(error),
          },
        );
      }
    };

    const finishAlreadyMerged = async (commitHash: string | null): Promise<WorktreeMergeJob> => {
      const result = buildResult(state.jobId, branch, commitHash, committedChanges, true);
      let stashRestoreError: string | null = null;
      if (stashRef) {
        const restored = await restoreStashIfPresent(repoRoot, stashRef);
        if (!restored.ok) stashRestoreError = restored.error;
      }
      if (stashRestoreError) {
        const message = `Ветка ${branch} уже вмержена, но не удалось вернуть незакоммиченные изменения основной папки: ${stashRestoreError}. Изменения сохранены в git stash (${stashMessage ?? stashRef}) — разрешите конфликт и выполните git stash pop`;
        const error = buildMergeErrorBody(
          {
            code: 'GIT_ERROR',
            message,
            details: { stashRef, stderr: stashRestoreError },
            stage: 'stash_restored',
            recoverable: true,
          },
          state.jobId,
        );
        await persist(
          { stage: 'failed', result, error },
          { stage: 'failed', detail: 'stash restore failed' },
        );
        return await finishWithLog(stashRestoreError);
      }
      if (stashRef) {
        await persist({ stage: 'stash_restored' }, { stage: 'stash_restored' });
      }
      await persist({ stage: 'done', result, error: null }, { stage: 'done' });
      return await finishWithLog(null);
    };

    const mergeTree = await tryMergeTree(repoRoot, expectedHead, branchRef);
    let tree: string;
    if (mergeTree.kind === 'unsupported') {
      usedFallback = true;
      await persist(
        { fallback: 'merge-squash' },
        { stage: 'prepared', detail: 'merge-tree недоступен, fallback merge --squash' },
      );
      try {
        await execGit(
          ['-c', 'core.editor=true', 'merge', '--squash', branch],
          repoRoot,
          MERGE_TIMEOUT_MS,
        );
      } catch (error) {
        const stderr = describeGitError(error);
        const unmerged = await execGit(
          ['diff', '--name-only', '--diff-filter=U', '-z', '--no-renames'],
          repoRoot,
        ).catch(() => '');
        const conflicts = parseNullSeparated(unmerged);
        const conflictId = await persistConflictOnConflict(options.conflictStore, {
          repoRoot,
          projectPath,
          projectId: state.projectId ?? null,
          sessionId: state.sessionId,
          branch,
          baseBranch,
          expectedHead: expectedHead as string,
          branchHead: await revParse(branchRef, repoRoot),
          worktreePath: state.worktreePath,
          commitMessage: state.commitMessage,
          conflicts,
          autoTree: null,
        });
        throw new MergeJobError(
          'CONFLICT',
          `Не удалось вмержить ветку ${branch}: конфликт изменений с основной веткой (${stderr})`,
          {
            stage: 'squashed',
            details: { conflicts, ...(conflictId ? { conflictId } : {}), stderr },
            stderr,
          },
        );
      }
      const hasStagedChanges = await execGit(['diff', '--cached', '--quiet'], repoRoot)
        .then(() => false)
        .catch(() => true);
      if (!hasStagedChanges) {
        await clearSquashMessage(repoRoot);
        await execGit(['reset', '--hard', expectedHead], repoRoot).catch(() => undefined);
        return await finishAlreadyMerged(expectedHead);
      }
      tree = (await execGit(['write-tree'], repoRoot)).trim();
      await execGit(['reset', '--hard', expectedHead], repoRoot, MERGE_TIMEOUT_MS);
      await clearSquashMessage(repoRoot);
    } else if (mergeTree.kind === 'conflict') {
      const conflictSuffix = mergeTree.conflicts.length
        ? ` (${formatPathList(mergeTree.conflicts)})`
        : '';
      const conflictId = await persistConflictOnConflict(options.conflictStore, {
        repoRoot,
        projectPath,
        projectId: state.projectId ?? null,
        sessionId: state.sessionId,
        branch,
        baseBranch,
        expectedHead,
        branchHead: await revParse(branchRef, repoRoot),
        worktreePath: state.worktreePath,
        commitMessage: state.commitMessage,
        conflicts: mergeTree.conflicts,
        autoTree: mergeTree.tree ?? null,
      });
      throw new MergeJobError(
        'CONFLICT',
        `Не удалось вмержить ветку ${branch}: конфликт изменений с основной веткой${conflictSuffix}`,
        {
          stage: 'squashed',
          details: {
            conflicts: mergeTree.conflicts,
            ...(conflictId ? { conflictId } : {}),
            stderr: mergeTree.output,
          },
          stderr: mergeTree.output,
        },
      );
    } else {
      tree = mergeTree.tree;
    }

    const headTree = (await execGit(['rev-parse', `${expectedHead}^{tree}`], repoRoot)).trim();
    if (tree === headTree) {
      if (usedFallback) await clearSquashMessage(repoRoot);
      return await finishAlreadyMerged(expectedHead);
    }

    const newCommit = await commitTree(tree);
    await persist(
      { newCommit, stage: 'squashed' },
      { stage: 'squashed', detail: usedFallback ? 'merge-squash tree' : 'merge-tree' },
    );

    try {
      await execGit(
        ['update-ref', `refs/heads/${baseBranch}`, newCommit, expectedHead],
        repoRoot,
        MERGE_TIMEOUT_MS,
      );
    } catch (error) {
      throw new MergeJobError(
        'GIT_ERROR',
        `Не удалось обновить ветку ${baseBranch}: ${describeGitError(error)}`,
        {
          stage: 'squashed',
          details: { stderr: describeGitError(error) },
          stderr: describeGitError(error),
        },
      );
    }
    committedApplied = true;
    await persist({ stage: 'committed' }, { stage: 'committed', detail: newCommit.slice(0, 12) });

    await execGit(['reset', '--hard', newCommit], repoRoot, MERGE_TIMEOUT_MS);
    await clearSquashMessage(repoRoot);

    let stashRestoreError: string | null = null;
    if (stashRef) {
      const restored = await restoreStashIfPresent(repoRoot, stashRef);
      if (!restored.ok) stashRestoreError = restored.error;
    }
    const result = buildResult(state.jobId, branch, newCommit, committedChanges, false);
    if (stashRestoreError) {
      const message = `Ветка ${branch} вмержена (коммит ${newCommit}), но не удалось вернуть незакоммиченные изменения основной папки: ${stashRestoreError}. Изменения сохранены в git stash (${stashMessage ?? stashRef}) — разрешите конфликт и выполните git stash pop`;
      const error = buildMergeErrorBody(
        {
          code: 'GIT_ERROR',
          message,
          details: { commitHash: newCommit, stashRef, stderr: stashRestoreError },
          stage: 'stash_restored',
          recoverable: true,
        },
        state.jobId,
      );
      await persist(
        { stage: 'failed', result, error },
        { stage: 'failed', detail: 'stash restore failed' },
      );
      return await finishWithLog(stashRestoreError);
    }
    await persist({ stage: 'stash_restored' }, { stage: 'stash_restored' });
    await persist({ stage: 'done', result, error: null }, { stage: 'done' });
    return await finishWithLog(null);
  } catch (error) {
    const mergeError =
      error instanceof MergeJobError
        ? error
        : new MergeJobError('GIT_ERROR', `Не удалось вмержить ветку ${branch}: ${describeGitError(error)}`, {
            stage: state.stage,
            details: { stderr: describeGitError(error) },
            stderr: describeGitError(error),
          });

    if (committedApplied) {
      // Ветка уже переведена на новый коммит — откатывать нельзя. Оставляем
      // job не терминальным, чтобы восстановление доделало reset/stash/БД.
      const errorBody = buildMergeErrorBody(
        {
          code: mergeError.code,
          message: mergeError.message,
          details: mergeError.details,
          stage: 'committed',
          recoverable: true,
        },
        state.jobId,
      );
      await persist(
        { error: errorBody, stage: 'committed' },
        { stage: 'committed', detail: 'completion retry needed', stderr: mergeError.stderr },
      ).catch(() => undefined);
      return state;
    }

    let restoreNote = '';
    let stashRestoreError: string | null = null;
    if (usedFallback && expectedHead) {
      await execGit(['reset', '--hard', expectedHead], repoRoot).catch(() => undefined);
      await clearSquashMessage(repoRoot).catch(() => undefined);
    }
    if (stashRef) {
      const restored = await restoreStashIfPresent(repoRoot, stashRef);
      if (!restored.ok) {
        stashRestoreError = restored.error;
        restoreNote = `. Не удалось вернуть незакоммиченные изменения основной папки (${restored.error}); они сохранены в git stash (${stashMessage ?? stashRef}) — выполните git stash pop вручную`;
      }
    }
    const details =
      stashRestoreError || mergeError.details !== undefined
        ? {
            ...(typeof mergeError.details === 'object' && mergeError.details !== null
              ? (mergeError.details as Record<string, unknown>)
              : mergeError.details !== undefined
                ? { cause: mergeError.details }
                : {}),
            ...(stashRestoreError ? { stashRestoreError, stashRef } : {}),
          }
        : undefined;
    const errorBody = buildMergeErrorBody(
      {
        code: mergeError.code,
        message: `${mergeError.message}${restoreNote}`,
        details,
        stage: mergeError.stage ?? state.stage,
        recoverable: mergeError.recoverable,
      },
      state.jobId,
    );
    await persist({ stage: 'failed', error: errorBody, result: null }, { stage: 'failed', detail: errorBody.code });
    return await finishWithLog(mergeError.stderr ?? stashRestoreError ?? null);
  }
}

export interface CompleteConflictOptions extends ExecuteMergeOptions {}

async function indexUpdateConflictFile(
  repoRoot: string,
  filePath: string,
  action: { deleted: true } | { content: Buffer; mode: string },
  env: NodeJS.ProcessEnv,
): Promise<void> {
  if ('deleted' in action) {
    await execGit(
      ['update-index', '--force-remove', '--', filePath],
      repoRoot,
      MERGE_TIMEOUT_MS,
      env,
    ).catch(() => undefined);
    return;
  }
  const hashBuffer = await execGitBuffer(
    ['hash-object', '-w', '--stdin'],
    repoRoot,
    action.content,
    MERGE_TIMEOUT_MS,
  );
  const hash = hashBuffer.toString('utf8').trim();
  if (!hash) throw new Error('git hash-object не вернул идентификатор blob');
  await execGit(
    ['update-index', '--add', '--cacheinfo', `${action.mode},${hash},${filePath}`],
    repoRoot,
    MERGE_TIMEOUT_MS,
    env,
  );
}

/**
 * Завершает разрешение конфликта: собирает итоговое дерево через временный
 * индекс (`GIT_INDEX_FILE`), не меняя основную рабочую копию до CAS update-ref,
 * затем тем же атомарным путём обновляет основную ветку, переводит рабочую
 * копию и возвращает stash пользователя.
 */
export async function executeConflictCompletion(
  job: WorktreeMergeJob,
  onUpdate: (state: WorktreeMergeJob) => Promise<void>,
  options: CompleteConflictOptions = {},
): Promise<WorktreeMergeJob> {
  const startedAt = Date.parse(job.createdAt) || Date.now();
  const logEnabled = options.log !== false;
  let state: WorktreeMergeJob = {
    ...job,
    steps: [...(job.steps ?? [])],
  };
  const projectPath = path.resolve(job.projectPath);
  const branch = job.branch;
  const branchRef = `refs/heads/${branch}`;

  const persist = async (
    patch: Partial<WorktreeMergeJob>,
    step?: Omit<WorktreeMergeJobStep, 'at'>,
  ): Promise<void> => {
    const at = new Date().toISOString();
    state = {
      ...state,
      ...patch,
      updatedAt: at,
      steps: step ? [...state.steps, { ...step, at }] : state.steps,
    };
    await onUpdate(state);
  };

  const finishWithLog = async (stderr?: string | null): Promise<WorktreeMergeJob> => {
    if (logEnabled) {
      await appendWorktreeMergeLog(
        projectPath,
        buildTerminalLogRecord(state, startedAt, stderr ?? null),
      );
    }
    return state;
  };

  let committedApplied = false;
  let usedFallback = false;
  let expectedHead: string | null = state.expectedHead;
  let stashRef: string | null = state.stashRef;
  let stashMessage: string | null = state.stashMessage;
  let committedChanges = state.committedChanges === true;
  let repoRoot = projectPath;
  let tempIndexDir: string | null = null;

  try {
    if (!options.conflictStore || !state.conflictId) {
      throw new MergeJobError('NOT_FOUND', 'Активное разрешение конфликта не найдено', {
        stage: 'prepared',
        recoverable: false,
      });
    }
    const conflictState = await options.conflictStore.read(projectPath, state.conflictId);
    if (!conflictState) {
      throw new MergeJobError('NOT_FOUND', 'Активное разрешение конфликта не найдено', {
        stage: 'prepared',
        recoverable: false,
      });
    }
    if (!(await refExists(branchRef, projectPath))) {
      throw new MergeJobError('BRANCH_NOT_FOUND', `Ветка worktree не найдена: ${branch}`, {
        stage: 'prepared',
      });
    }

    // Авто-коммит незакоммиченных изменений worktree (как в обычном мерже).
    let worktreeRoot: string | null = null;
    if (state.worktreePath) {
      try {
        worktreeRoot = (
          await execGit(['rev-parse', '--show-toplevel'], state.worktreePath)
        ).trim();
      } catch {
        worktreeRoot = null;
      }
    }
    if (worktreeRoot) {
      const statusOutput = await execGit(['status', '--porcelain'], worktreeRoot);
      if (statusOutput.trim()) {
        try {
          await execGit(['add', '-A'], worktreeRoot);
          await execGit(['commit', '-m', state.commitMessage], worktreeRoot, MERGE_TIMEOUT_MS);
          committedChanges = true;
          await persist({ committedChanges: true }, { stage: 'prepared', detail: 'worktree auto-commit' });
        } catch (error) {
          throw new MergeJobError(
            'GIT_ERROR',
            `Не удалось закоммитить изменения worktree: ${describeGitError(error)}`,
            {
              stage: 'prepared',
              details: { stderr: describeGitError(error) },
              stderr: describeGitError(error),
            },
          );
        }
      }
    }

    const baseBranch = state.baseBranch || conflictState.baseBranch;
    const compareRef = `refs/heads/${baseBranch}`;
    if (!(await refExists(compareRef, projectPath))) {
      throw new MergeJobError(
        'BRANCH_NOT_FOUND',
        `Основная ветка «${baseBranch}» не найдена в репозитории`,
        { stage: 'prepared' },
      );
    }
    let currentBranch: string;
    try {
      currentBranch = (
        await execGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], projectPath)
      ).trim();
    } catch {
      throw new MergeJobError(
        'BRANCH_MISMATCH',
        'Основной проект находится в detached HEAD — переключитесь на основную ветку',
        { stage: 'prepared' },
      );
    }
    if (currentBranch !== baseBranch) {
      throw new MergeJobError(
        'BRANCH_MISMATCH',
        `В основной папке открыта ветка «${currentBranch}», а worktree создан от «${baseBranch}». Переключитесь на «${baseBranch}» и повторите вмерживание`,
        { stage: 'prepared' },
      );
    }

    const conflictFiles = conflictState.files.filter((file) => !file.autoMerged);
    const unresolved = conflictFiles.filter((file) => file.status !== 'resolved');
    if (unresolved.length > 0) {
      throw new MergeJobError(
        'CONFLICT_NOT_RESOLVED',
        `Не все конфликтные файлы разрешены: ${formatPathList(unresolved.map((file) => file.path))}`,
        {
          stage: 'prepared',
          details: { files: unresolved.map((file) => file.path) },
          recoverable: true,
        },
      );
    }

    expectedHead = conflictState.expectedHead;
    const currentHead = await revParse(compareRef, projectPath);
    if (!currentHead || currentHead !== expectedHead) {
      throw new MergeJobError(
        'CONFLICT_STALE',
        `Основная ветка «${baseBranch}» изменилась во время разрешения конфликта. Перезапустите вмерживание`,
        {
          stage: 'prepared',
          details: {
            reason: 'base_changed',
            expectedHead,
            currentHead,
            baseBranch,
          },
          recoverable: true,
        },
      );
    }
    const currentBranchHead = await revParse(branchRef, projectPath);
    if (!currentBranchHead || currentBranchHead !== conflictState.branchHead) {
      throw new MergeJobError(
        'CONFLICT_STALE',
        `Ветка worktree «${branch}» изменилась во время разрешения конфликта. Перезапустите вмерживание`,
        {
          stage: 'prepared',
          details: {
            reason: 'branch_changed',
            expectedBranchHead: conflictState.branchHead,
            currentBranchHead,
            branch,
          },
          recoverable: true,
        },
      );
    }
    repoRoot = await resolveRepoRoot(projectPath);
    await ensureMergeDataExcluded(repoRoot, options.dataDir);
    await persist(
      { baseBranch, expectedHead },
      { stage: 'prepared', detail: `resolve conflict ${conflictState.conflictId}` },
    );

    const workingCopyKind = Boolean(
      conflictState.kind === 'working-copy' &&
        conflictState.targetCommit &&
        conflictState.workingCopySnapshot,
    );
    const snapshotMode = Boolean(state.baseSnapshot || conflictState.kind);

    if (!snapshotMode) {
      let userPaths: string[] = [];
      try {
        userPaths = await listWorkingTreePaths(repoRoot);
      } catch (error) {
        throw new MergeJobError(
          'GIT_ERROR',
          `Не удалось проверить состояние основной папки: ${describeGitError(error)}`,
          {
            stage: 'prepared',
            details: { stderr: describeGitError(error) },
            stderr: describeGitError(error),
          },
        );
      }
      if (userPaths.length > 0) {
        const branchPaths = await listBranchChangedPaths(repoRoot, branchRef);
        for (const file of conflictFiles) branchPaths.add(file.path);
        const overlapping = userPaths.filter((filePath) => branchPaths.has(filePath));
        if (overlapping.length > 0) {
          throw new MergeJobError(
            'BOARD_DIRTY_CONFLICT',
            `Не удалось вмержить ветку ${branch}: незакоммиченные изменения в основной папке пересекаются с изменениями ветки (${formatPathList(overlapping)}). Закоммитьте, уберите или переименуйте эти изменения и повторите вмерживание`,
            { stage: 'prepared', details: { paths: overlapping } },
          );
        }
        const stash = await stashUserChanges(repoRoot, branch);
        stashRef = stash.ref;
        stashMessage = stash.message;
        await persist({ stashRef, stashMessage }, { stage: 'prepared', detail: 'stash user changes' });
      }
    }

    const mergeTree = workingCopyKind
      ? await tryMergeTree(
          repoRoot,
          conflictState.workingCopySnapshot as string,
          conflictState.targetCommit as string,
        )
      : snapshotMode
        ? await tryMergeTreeWithBase(
            repoRoot,
            conflictState.mergeBase ?? state.baseSnapshot ?? null,
            expectedHead,
            branchRef,
          )
        : await tryMergeTree(repoRoot, expectedHead, branchRef);
    let autoTree: string | null = null;
    if (mergeTree.kind === 'tree') autoTree = mergeTree.tree;
    else if (mergeTree.kind === 'conflict') autoTree = mergeTree.tree ?? null;
    else {
      throw new MergeJobError(
        'GIT_ERROR',
        'git merge-tree недоступен для сборки результата слияния — обновите git',
        { stage: 'squashed' },
      );
    }
    if (!autoTree) {
      throw new MergeJobError('GIT_ERROR', 'Не удалось получить дерево автоматического слияния', {
        stage: 'squashed',
      });
    }

    tempIndexDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-brain-merge-index-'));
    const indexEnv: NodeJS.ProcessEnv = {
      GIT_INDEX_FILE: path.join(tempIndexDir, 'index'),
    };
    await execGit(['read-tree', autoTree], repoRoot, MERGE_TIMEOUT_MS, indexEnv);

    for (const file of conflictFiles) {
      if (file.binary) {
        let choice = file.resolvedChoice ?? null;
        if (file.draftDeleted === true) choice = 'delete';
        if (!choice) {
          throw new MergeJobError(
            'CONFLICT_NOT_RESOLVED',
            `Для бинарного файла ${file.path} не выбран вариант разрешения`,
            {
              stage: 'squashed',
              details: { files: [file.path] },
              recoverable: true,
            },
          );
        }
        if (choice === 'delete') {
          await indexUpdateConflictFile(repoRoot, file.path, { deleted: true }, indexEnv);
          continue;
        }
        const blob = choice === 'ours' ? file.oursBlob : file.theirsBlob;
        const blobExists = choice === 'ours' ? file.oursExists : file.theirsExists;
        if (!blob && !blobExists) {
          await indexUpdateConflictFile(repoRoot, file.path, { deleted: true }, indexEnv);
          continue;
        }
        if (!blob) {
          throw new MergeJobError(
            'CONFLICT_NOT_RESOLVED',
            `Не удалось найти blob выбранной версии файла ${file.path}`,
            { stage: 'squashed', details: { files: [file.path] }, recoverable: true },
          );
        }
        const mode =
          (choice === 'ours' ? file.oursMode : file.theirsMode) ||
          file.oursMode ||
          file.theirsMode ||
          file.baseMode ||
          '100644';
        await indexUpdateConflictFile(
          repoRoot,
          file.path,
          { content: await execGitBuffer(['cat-file', 'blob', blob], repoRoot, Buffer.alloc(0)), mode },
          indexEnv,
        );
        continue;
      }

      let deleted = file.draftDeleted === true || file.resolvedChoice === 'delete';
      let content: string | null = null;
      if (!deleted) {
        if (typeof file.draftContent === 'string') {
          content = file.draftContent;
        } else if (file.resolvedChoice === 'ours' || file.resolvedChoice === 'theirs') {
          const sideExists = file.resolvedChoice === 'ours' ? file.oursExists : file.theirsExists;
          if (!sideExists) {
            deleted = true;
          } else {
            content =
              (file.resolvedChoice === 'ours' ? file.ours : file.theirs) ?? '';
          }
        } else if (typeof file.result === 'string') {
          content = file.result;
        }
      }
      if (deleted) {
        await indexUpdateConflictFile(repoRoot, file.path, { deleted: true }, indexEnv);
        continue;
      }
      if (content === null) {
        throw new MergeJobError(
          'CONFLICT_NOT_RESOLVED',
          `Для файла ${file.path} не передан итоговый результат разрешения`,
          { stage: 'squashed', details: { files: [file.path] }, recoverable: true },
        );
      }
      const mode =
        file.oursMode || file.theirsMode || file.baseMode || '100644';
      await indexUpdateConflictFile(
        repoRoot,
        file.path,
        { content: Buffer.from(content, 'utf8'), mode },
        indexEnv,
      );
    }

    const tree = (await execGit(['write-tree'], repoRoot, MERGE_TIMEOUT_MS, indexEnv)).trim();
    if (!tree) {
      throw new MergeJobError('GIT_ERROR', 'git write-tree не вернул дерево результата', {
        stage: 'squashed',
      });
    }
    await fs.rm(tempIndexDir, { recursive: true, force: true }).catch(() => undefined);
    tempIndexDir = null;

    let newCommit: string;
    let resultTree: string | null = null;
    if (workingCopyKind) {
      newCommit = conflictState.targetCommit as string;
      resultTree = tree;
      await persist(
        { newCommit, workingTree: tree, stage: 'squashed' },
        { stage: 'squashed', detail: 'resolved working-copy conflict tree' },
      );
    } else {
      try {
        const output = await execGit(
          ['commit-tree', tree, '-p', expectedHead, '-m', state.commitMessage],
          repoRoot,
          MERGE_TIMEOUT_MS,
        );
        newCommit = output.trim();
        if (!newCommit) throw new Error('git commit-tree не вернул коммит');
      } catch (error) {
        throw new MergeJobError(
          'GIT_ERROR',
          `Не удалось создать squash-коммит: ${describeGitError(error)}`,
          {
            stage: 'squashed',
            details: { stderr: describeGitError(error) },
            stderr: describeGitError(error),
          },
        );
      }
      if (snapshotMode) {
        resultTree = tree;
        const working = await createWorkingTreeSnapshot(repoRoot, {
          parent: expectedHead,
          commit: true,
          message: `dev-brain: рабочая копия основной папки перед мержем ${branch}`,
        });
        if (working.changed && working.commit) {
          const wcMerge = await tryMergeTree(repoRoot, working.commit, newCommit);
          if (wcMerge.kind === 'unsupported') {
            throw new MergeJobError(
              'GIT_ERROR',
              'git merge-tree недоступен для проверки рабочей копии — обновите git',
              { stage: 'squashed' },
            );
          }
          if (wcMerge.kind === 'conflict') {
            const suffix = wcMerge.conflicts.length
              ? ` (${formatPathList(wcMerge.conflicts)})`
              : '';
            throw new MergeJobError(
              'CONFLICT',
              `Не удалось вмержить ветку ${branch}: конфликт изменений с незакоммиченными правками основной папки${suffix}`,
              {
                stage: 'squashed',
                details: {
                  conflicts: wcMerge.conflicts,
                  workingCopyConflict: true,
                  stderr: wcMerge.output,
                },
                stderr: wcMerge.output,
              },
            );
          }
          resultTree = wcMerge.tree;
        }
        await persist(
          { newCommit, workingTree: resultTree, stage: 'squashed' },
          { stage: 'squashed', detail: 'resolved conflict tree' },
        );
      } else {
        await persist(
          { newCommit, stage: 'squashed' },
          { stage: 'squashed', detail: 'resolved conflict tree' },
        );
      }
    }

    try {
      await execGit(
        ['update-ref', `refs/heads/${baseBranch}`, newCommit, expectedHead],
        repoRoot,
        MERGE_TIMEOUT_MS,
      );
    } catch (error) {
      const currentNow = await revParse(`refs/heads/${baseBranch}`, repoRoot);
      if (currentNow && currentNow !== expectedHead) {
        throw new MergeJobError(
          'CONFLICT_STALE',
          `Основная ветка «${baseBranch}» изменилась во время разрешения конфликта. Перезапустите вмерживание`,
          {
            stage: 'squashed',
            details: {
              reason: 'base_changed',
              expectedHead,
              currentHead: currentNow,
              baseBranch,
            },
            recoverable: true,
          },
        );
      }
      throw new MergeJobError(
        'GIT_ERROR',
        `Не удалось обновить ветку ${baseBranch}: ${describeGitError(error)}`,
        {
          stage: 'squashed',
          details: { stderr: describeGitError(error) },
          stderr: describeGitError(error),
        },
      );
    }
    committedApplied = true;
    await persist({ stage: 'committed' }, { stage: 'committed', detail: newCommit.slice(0, 12) });

    if (snapshotMode) {
      await materializeTreeWithIndex(
        repoRoot,
        resultTree ?? tree,
        newCommit,
        expectedHead,
      );
      await clearSquashMessage(repoRoot);
      await removeSnapshotRef(repoRoot, state.sessionId).catch(() => undefined);
      const result = buildResult(state.jobId, branch, newCommit, committedChanges, false);
      await persist({ stage: 'done', result, error: null }, { stage: 'done' });
      return await finishWithLog(null);
    }

    await execGit(['reset', '--hard', newCommit], repoRoot, MERGE_TIMEOUT_MS);
    await clearSquashMessage(repoRoot);

    let stashRestoreError: string | null = null;
    if (stashRef) {
      const restored = await restoreStashIfPresent(repoRoot, stashRef);
      if (!restored.ok) stashRestoreError = restored.error;
    }
    const result = buildResult(state.jobId, branch, newCommit, committedChanges, false);
    if (stashRestoreError) {
      const message = `Ветка ${branch} вмержена (коммит ${newCommit}), но не удалось вернуть незакоммиченные изменения основной папки: ${stashRestoreError}. Изменения сохранены в git stash (${stashMessage ?? stashRef}) — разрешите конфликт и выполните git stash pop`;
      const error = buildMergeErrorBody(
        {
          code: 'GIT_ERROR',
          message,
          details: { commitHash: newCommit, stashRef, stderr: stashRestoreError },
          stage: 'stash_restored',
          recoverable: true,
        },
        state.jobId,
      );
      await persist(
        { stage: 'failed', result, error },
        { stage: 'failed', detail: 'stash restore failed' },
      );
      return await finishWithLog(stashRestoreError);
    }
    if (stashRef) {
      await persist({ stage: 'stash_restored' }, { stage: 'stash_restored' });
    }
    await persist({ stage: 'done', result, error: null }, { stage: 'done' });
    return await finishWithLog(null);
  } catch (error) {
    if (tempIndexDir) {
      await fs.rm(tempIndexDir, { recursive: true, force: true }).catch(() => undefined);
    }
    const mergeError =
      error instanceof MergeJobError
        ? error
        : new MergeJobError(
            'GIT_ERROR',
            `Не удалось завершить вмерживание ветки ${branch}: ${describeGitError(error)}`,
            {
              stage: state.stage,
              details: { stderr: describeGitError(error) },
              stderr: describeGitError(error),
            },
          );

    if (committedApplied) {
      const errorBody = buildMergeErrorBody(
        {
          code: mergeError.code,
          message: mergeError.message,
          details: mergeError.details,
          stage: 'committed',
          recoverable: true,
        },
        state.jobId,
      );
      await persist(
        { error: errorBody, stage: 'committed' },
        { stage: 'committed', detail: 'completion retry needed', stderr: mergeError.stderr },
      ).catch(() => undefined);
      return state;
    }

    let restoreNote = '';
    let stashRestoreError: string | null = null;
    if (usedFallback && expectedHead) {
      await execGit(['reset', '--hard', expectedHead], repoRoot).catch(() => undefined);
      await clearSquashMessage(repoRoot).catch(() => undefined);
    }
    if (stashRef) {
      const restored = await restoreStashIfPresent(repoRoot, stashRef);
      if (!restored.ok) {
        stashRestoreError = restored.error;
        restoreNote = `. Не удалось вернуть незакоммиченные изменения основной папки (${restored.error}); они сохранены в git stash (${stashMessage ?? stashRef}) — выполните git stash pop вручную`;
      }
    }
    const details =
      stashRestoreError || mergeError.details !== undefined
        ? {
            ...(typeof mergeError.details === 'object' && mergeError.details !== null
              ? (mergeError.details as Record<string, unknown>)
              : mergeError.details !== undefined
                ? { cause: mergeError.details }
                : {}),
            ...(stashRestoreError ? { stashRestoreError, stashRef } : {}),
          }
        : undefined;
    const errorBody = buildMergeErrorBody(
      {
        code: mergeError.code,
        message: `${mergeError.message}${restoreNote}`,
        details,
        stage: mergeError.stage ?? state.stage,
        recoverable: mergeError.recoverable,
      },
      state.jobId,
    );
    await persist(
      { stage: 'failed', error: errorBody, result: null },
      { stage: 'failed', detail: errorBody.code },
    );
    return await finishWithLog(mergeError.stderr ?? stashRestoreError ?? null);
  }
}

export interface RecoverOptions {
  log?: boolean;
  dataDir?: string;
}

/**
 * Восстанавливает прерванный job по журналу: если ветка уже переведена на
 * newCommit — доделывает reset/stash_pop/result; если HEAD остался на
 * expectedHead — убирает следы и возвращает stash, помечая job как INTERRUPTED.
 */
export async function recoverInterruptedJob(
  job: WorktreeMergeJob,
  onUpdate: (state: WorktreeMergeJob) => Promise<void>,
  options: RecoverOptions = {},
): Promise<WorktreeMergeJob> {
  if (isTerminalStage(job.stage)) return job;
  const startedAt = Date.parse(job.createdAt) || Date.now();
  const logEnabled = options.log !== false;
  let state: WorktreeMergeJob = { ...job, steps: [...(job.steps ?? [])] };
  const projectPath = path.resolve(job.projectPath);

  const persist = async (
    patch: Partial<WorktreeMergeJob>,
    step?: Omit<WorktreeMergeJobStep, 'at'>,
  ): Promise<void> => {
    const at = new Date().toISOString();
    state = {
      ...state,
      ...patch,
      updatedAt: at,
      steps: step ? [...state.steps, { at, ...step }] : state.steps,
    };
    await onUpdate(state);
  };
  const finishWithLog = async (stderr?: string | null): Promise<WorktreeMergeJob> => {
    if (logEnabled) {
      await appendWorktreeMergeLog(
        projectPath,
        buildTerminalLogRecord(state, startedAt, stderr ?? null),
      );
    }
    return state;
  };

  let repoRoot = projectPath;
  try {
    repoRoot = await resolveRepoRoot(projectPath);
    await ensureMergeDataExcluded(repoRoot, options.dataDir);
    let baseBranch = state.baseBranch;
    if (!baseBranch) {
      try {
        baseBranch = (
          await execGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], projectPath)
        ).trim();
      } catch {
        baseBranch = null;
      }
    }
    const currentRef = baseBranch
      ? await revParse(`refs/heads/${baseBranch}`, repoRoot)
      : await revParse('HEAD', repoRoot);

    let stashRef = state.stashRef;
    if (!stashRef) {
      stashRef = await findStashByMessage(repoRoot, state.branch);
      if (stashRef) {
        await persist({ stashRef }, { stage: state.stage, detail: 'stash rediscovered' });
      }
    }
    const expectedHead = state.expectedHead;
    const newCommit = state.newCommit;
    const stashMessage = state.stashMessage;

    if (newCommit && currentRef === newCommit) {
      // Коммит уже применён к ветке — доделываем рабочую копию и stash.
      try {
        if (state.baseSnapshot) {
          const resultTree =
            state.workingTree ||
            (await revParse(`${newCommit}^{tree}`, repoRoot));
          if (resultTree) {
            await materializeTreeWithIndex(
              repoRoot,
              resultTree,
              newCommit,
              state.expectedHead,
            );
          } else {
            await execGit(['reset', '--hard', newCommit], repoRoot, MERGE_TIMEOUT_MS);
          }
          await removeSnapshotRef(repoRoot, state.sessionId).catch(() => undefined);
        } else {
          await execGit(['reset', '--hard', newCommit], repoRoot, MERGE_TIMEOUT_MS);
        }
      } catch (error) {
        const errorBody = buildMergeErrorBody(
          {
            code: 'GIT_ERROR',
            message: `Не удалось перевести рабочую копию на ${newCommit.slice(0, 12)}: ${describeGitError(error)}`,
            details: { stderr: describeGitError(error) },
            stage: 'committed',
            recoverable: true,
          },
          state.jobId,
        );
        await persist({ error: errorBody }).catch(() => undefined);
        return state;
      }
      await clearSquashMessage(repoRoot);
      let stashRestoreError: string | null = null;
      if (stashRef) {
        const restored = await restoreStashIfPresent(repoRoot, stashRef);
        if (!restored.ok) stashRestoreError = restored.error;
      }
      const result = buildResult(
        state.jobId,
        state.branch,
        newCommit,
        state.committedChanges === true,
        false,
      );
      if (stashRestoreError) {
        const message = `Ветка ${state.branch} вмержена (коммит ${newCommit}), но не удалось вернуть незакоммиченные изменения основной папки: ${stashRestoreError}. Изменения сохранены в git stash (${stashMessage ?? stashRef}) — разрешите конфликт и выполните git stash pop`;
        const errorBody = buildMergeErrorBody(
          {
            code: 'GIT_ERROR',
            message,
            details: { commitHash: newCommit, stashRef, stderr: stashRestoreError },
            stage: 'stash_restored',
            recoverable: true,
          },
          state.jobId,
        );
        await persist(
          { stage: 'failed', result, error: errorBody },
          { stage: 'failed', detail: 'recovered stash restore failed' },
        );
        return await finishWithLog(stashRestoreError);
      }
      if (stashRef) {
        await persist({ stage: 'stash_restored' }, { stage: 'stash_restored', detail: 'recovered' });
      }
      await persist({ stage: 'done', result, error: null }, { stage: 'done', detail: 'recovered' });
      return await finishWithLog(null);
    }

    // Коммит не применён к ветке: основная папка должна остаться на expectedHead.
    if (state.fallback && expectedHead) {
      await execGit(['reset', '--hard', expectedHead], repoRoot).catch(() => undefined);
      await clearSquashMessage(repoRoot).catch(() => undefined);
    }
    let stashRestoreError: string | null = null;
    if (stashRef) {
      const restored = await restoreStashIfPresent(repoRoot, stashRef);
      if (!restored.ok) stashRestoreError = restored.error;
    }
    const diverged =
      expectedHead && currentRef && currentRef !== expectedHead
        ? `Основная ветка изменилась вне операции (ожидался ${expectedHead.slice(0, 12)}, сейчас ${currentRef.slice(0, 12)})`
        : 'Коммит не был применён к основной ветке';
    const restoreNote = stashRestoreError
      ? `. Не удалось вернуть незакоммиченные изменения основной папки (${stashRestoreError}); они сохранены в git stash (${stashMessage ?? stashRef}) — выполните git stash pop вручную`
      : '';
    const errorBody = buildMergeErrorBody(
      {
        code: 'INTERRUPTED',
        message: `Вмерживание ветки ${state.branch} было прервано на стадии «${state.stage}»: ${diverged}${restoreNote}. Повторите вмерживание.`,
        details: {
          stage: state.stage,
          expectedHead,
          newCommit,
          ...(stashRestoreError ? { stashRestoreError, stashRef } : {}),
        },
        stage: state.stage,
        recoverable: true,
      },
      state.jobId,
    );
    await persist(
      { stage: 'failed', error: errorBody, result: null },
      { stage: 'failed', detail: 'interrupted' },
    );
    return await finishWithLog(stashRestoreError);
  } catch (error) {
    const errorBody = buildMergeErrorBody(
      {
        code: 'GIT_ERROR',
        message: `Не удалось восстановить прерванное вмерживание ветки ${state.branch}: ${describeGitError(error)}`,
        details: { stderr: describeGitError(error) },
        stage: state.stage,
        recoverable: true,
      },
      state.jobId,
    );
    await persist({ stage: 'failed', error: errorBody, result: null }).catch(() => undefined);
    return await finishWithLog(describeGitError(error));
  }
}
