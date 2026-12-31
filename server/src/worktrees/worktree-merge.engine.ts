import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as path from 'path';
import { buildMergeErrorBody } from './worktree-merge.exception';
import type {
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

async function ensureDevBrainExcluded(repoRoot: string): Promise<void> {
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
    if (lines.includes('.dev-brain/') || lines.includes('.dev-brain')) return;
    await fs.mkdir(path.dirname(excludeFile), { recursive: true });
    const prefix = content && !content.endsWith('\n') ? `${content}\n` : content;
    await fs.writeFile(excludeFile, `${prefix}.dev-brain/\n`, 'utf8');
  } catch {
    // исключение .dev-brain не критично для мержа
  }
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

export async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
  );
  await fs.writeFile(tmpPath, JSON.stringify(value, null, 2), 'utf8');
  try {
    await fs.rename(tmpPath, filePath);
  } catch (error) {
    // Windows иногда не переименовывает поверх существующего файла.
    await fs.rm(filePath, { force: true }).catch(() => undefined);
    try {
      await fs.rename(tmpPath, filePath);
    } catch {
      await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      throw error;
    }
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

interface MergeTreeSuccess {
  kind: 'tree';
  tree: string;
}
interface MergeTreeConflict {
  kind: 'conflict';
  conflicts: string[];
  output: string;
}
interface MergeTreeUnsupported {
  kind: 'unsupported';
}

async function tryMergeTree(
  repoRoot: string,
  expectedHead: string,
  branchRef: string,
): Promise<MergeTreeSuccess | MergeTreeConflict | MergeTreeUnsupported> {
  try {
    const output = await execGit(
      ['merge-tree', '--write-tree', '--name-only', '-z', expectedHead, branchRef],
      repoRoot,
      MERGE_TIMEOUT_MS,
    );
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
      const tokens = parseNullSeparated(execError.stdout ?? '');
      const conflicts = tokens.slice(1).map((item) => item.trim()).filter(Boolean);
      return { kind: 'conflict', conflicts, output: [stderr, stdout].filter(Boolean).join('\n') };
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

export interface ExecuteMergeOptions {
  /** Писать ли итоговую запись в `.dev-brain/logs/worktree-merge.log`. */
  log?: boolean;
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
        throw new MergeJobError(
          'CONFLICT',
          `Не удалось вмержить ветку ${branch}: конфликт изменений с основной веткой (${stderr})`,
          { stage: 'squashed', details: { stderr }, stderr },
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
      throw new MergeJobError(
        'CONFLICT',
        `Не удалось вмержить ветку ${branch}: конфликт изменений с основной веткой${conflictSuffix}`,
        {
          stage: 'squashed',
          details: { conflicts: mergeTree.conflicts, stderr: mergeTree.output },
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

export interface RecoverOptions {
  log?: boolean;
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
        await execGit(['reset', '--hard', newCommit], repoRoot, MERGE_TIMEOUT_MS);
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
