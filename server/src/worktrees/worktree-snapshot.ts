import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

const SNAPSHOT_TIMEOUT_MS = 120000;
const MAX_GIT_BUFFER = 64 * 1024 * 1024;

interface GitError extends Error {
  code?: string | number | null;
  stdout?: string;
  stderr?: string;
}

export function describeSnapshotGitError(error: unknown): string {
  if (error && typeof error === 'object') {
    const execError = error as GitError;
    const stderr = (execError.stderr ?? '').trim();
    const stdout = (execError.stdout ?? '').trim();
    if (stderr || stdout) return [stderr, stdout].filter(Boolean).join('\n');
    if (execError.message) return execError.message.replace(/^Command failed: git\s*/, '');
  }
  return 'Не удалось выполнить команду git';
}

export function execSnapshotGit(
  args: string[],
  cwd: string,
  options: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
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
          ...(options.env ?? {}),
        },
        maxBuffer: MAX_GIT_BUFFER,
        timeout: options.timeoutMs ?? SNAPSHOT_TIMEOUT_MS,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          const execError = error as GitError;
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

export function parseNullSeparated(output: string): string[] {
  return output.split('\0').filter((entry) => entry.length > 0);
}

/** Служебная ссылка, закрепляющая снимок рабочей копии до очистки worktree. */
export function snapshotRefName(sessionId: string): string {
  return `refs/dev-brain/snapshots/${sessionId}`;
}

/**
 * Добавляет `.dev-brain/` в `.git/info/exclude`, чтобы служебные файлы не
 * попадали в снимки/статус пользователя.
 */
export async function ensureDevBrainExcluded(repoRoot: string): Promise<void> {
  try {
    const gitPath = await execSnapshotGit(
      ['rev-parse', '--git-path', 'info/exclude'],
      repoRoot,
    );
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
    // Исключение .dev-brain не критично для снимка.
  }
}

const INTERNAL_IDENTITY = [
  '-c',
  'user.name=Dev Brain',
  '-c',
  'user.email=dev-brain@local',
];

export async function commitTreeObject(
  repoRoot: string,
  tree: string,
  parent: string,
  message: string,
): Promise<string> {
  const output = await execSnapshotGit(
    [...INTERNAL_IDENTITY, 'commit-tree', tree, '-p', parent, '-m', message],
    repoRoot,
  );
  const commit = output.trim();
  if (!commit) throw new Error('git commit-tree не вернул коммит');
  return commit;
}

export interface WorkingTreeSnapshot {
  /** Дерево рабочей копии (включая modified/deleted/untracked, без ignored). */
  tree: string;
  /** Коммит-снимок (если запрошен и дерево отличается от parent). */
  commit: string | null;
  /** Изменилось ли дерево рабочей копии относительно parent. */
  changed: boolean;
  parentTree: string;
}

/**
 * Создаёт снимок рабочей копии через временный индекс (`GIT_INDEX_FILE`):
 * индекс, ветка и рабочая копия пользователя не меняются.
 */
export async function createWorkingTreeSnapshot(
  repoRoot: string,
  options: {
    parent: string;
    message?: string;
    commit?: boolean;
    excludeDevBrain?: boolean;
  },
): Promise<WorkingTreeSnapshot> {
  if (options.excludeDevBrain !== false) {
    await ensureDevBrainExcluded(repoRoot);
  }
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-brain-snapshot-index-'));
  const env = { GIT_INDEX_FILE: path.join(tempDir, 'index') };
  try {
    const parentTree = (
      await execSnapshotGit(['rev-parse', `${options.parent}^{tree}`], repoRoot)
    ).trim();
    await execSnapshotGit(['read-tree', options.parent], repoRoot, { env });
    await execSnapshotGit(['add', '-A'], repoRoot, { env });
    const tree = (await execSnapshotGit(['write-tree'], repoRoot, { env })).trim();
    if (!tree) throw new Error('git write-tree не вернул дерево снимка');
    const changed = tree !== parentTree;
    let commit: string | null = null;
    if (options.commit && changed) {
      commit = await commitTreeObject(
        repoRoot,
        tree,
        options.parent,
        options.message ?? 'dev-brain: снимок рабочей копии',
      );
    }
    return { tree, commit, changed, parentTree };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Есть ли незакоммиченные/неотслеживаемые (не ignored) изменения в рабочей копии. */
export async function hasWorkingTreeChanges(repoRoot: string): Promise<boolean> {
  await ensureDevBrainExcluded(repoRoot);
  const output = await execSnapshotGit(
    ['status', '--porcelain=v1', '--untracked-files=all'],
    repoRoot,
  );
  return output.trim().length > 0;
}

async function listDeletedPaths(
  repoRoot: string,
  fromRef: string,
  toTree: string,
): Promise<string[]> {
  const output = await execSnapshotGit(
    ['diff', '--name-only', '-z', '--diff-filter=D', '--no-renames', fromRef, toTree],
    repoRoot,
  );
  return parseNullSeparated(output);
}

/**
 * Материализует дерево `tree` в рабочую копию, оставляя индекс на
 * `indexCommit` (правки пользователя остаются незакоммиченными поверх).
 * Неотслеживаемые/ignored файлы, не входящие в деревья, не трогаются.
 */
export async function materializeTreeWithIndex(
  repoRoot: string,
  tree: string,
  indexCommit: string,
  previousRef: string | null,
): Promise<void> {
  const deletions = new Set<string>();
  for (const entry of await listDeletedPaths(repoRoot, indexCommit, tree)) {
    deletions.add(entry);
  }
  if (previousRef) {
    for (const entry of await listDeletedPaths(repoRoot, previousRef, tree)) {
      deletions.add(entry);
    }
  }

  // Реальный индекс переводим на коммит результата (правки пользователя
  // остаются незакоммиченными относительно него).
  await execSnapshotGit(['read-tree', indexCommit], repoRoot);

  // Файлы результата пишем через временный индекс, не меняя real index.
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-brain-checkout-index-'));
  const env = { GIT_INDEX_FILE: path.join(tempDir, 'index') };
  try {
    await execSnapshotGit(['read-tree', tree], repoRoot, { env });
    await execSnapshotGit(['checkout-index', '-a', '-f'], repoRoot, {
      env,
      timeoutMs: SNAPSHOT_TIMEOUT_MS,
    });
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }

  for (const filePath of deletions) {
    const absolute = path.resolve(repoRoot, ...filePath.split('/'));
    const relative = path.relative(path.resolve(repoRoot), absolute);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue;
    await fs.rm(absolute, { force: true }).catch(() => undefined);
  }
}

export interface SnapshotDiffEntry {
  /** Путь относительно корня репозитория. */
  repoPath: string;
  repoOldPath?: string;
  letter: string;
}

/** `git diff --name-status -z -M <base> <target>` в виде записей. */
export async function diffNameStatus(
  repoRoot: string,
  base: string,
  target: string,
): Promise<SnapshotDiffEntry[]> {
  const output = await execSnapshotGit(
    [
      '-c',
      'core.quotePath=false',
      'diff',
      '--name-status',
      '-z',
      '-M',
      '--no-color',
      '--no-ext-diff',
      base,
      target,
    ],
    repoRoot,
  );
  const tokens = output.split('\0');
  const entries: SnapshotDiffEntry[] = [];
  let index = 0;
  while (index < tokens.length) {
    const statusToken = tokens[index];
    index += 1;
    if (!statusToken) continue;
    const letter = statusToken[0];
    if (letter === 'R' || letter === 'C') {
      const oldPath = tokens[index];
      const newPath = tokens[index + 1];
      index += 2;
      if (newPath) {
        entries.push({
          repoPath: newPath,
          ...(oldPath ? { repoOldPath: oldPath } : {}),
          letter,
        });
      }
    } else {
      const filePath = tokens[index];
      index += 1;
      if (filePath) entries.push({ repoPath: filePath, letter });
    }
  }
  return entries;
}

export async function removeSnapshotRef(
  repoRoot: string,
  sessionId: string | null | undefined,
): Promise<void> {
  if (!sessionId) return;
  await execSnapshotGit(
    ['update-ref', '-d', snapshotRefName(sessionId)],
    repoRoot,
  ).catch(() => undefined);
}

/** Префикс папки проекта внутри репозитория ('' если проект — корень). */
export async function resolveProjectPrefix(projectPath: string): Promise<string> {
  try {
    const output = await execSnapshotGit(['rev-parse', '--show-prefix'], projectPath);
    const prefix = output.trim().replace(/\\/g, '/');
    if (!prefix) return '';
    return prefix.endsWith('/') ? prefix : `${prefix}/`;
  } catch {
    return '';
  }
}

/** Путь от корня репозитория в путь проекта (относительно папки проекта). */
export function stripRepoPrefix(
  repoRelativePath: string,
  projectPrefix: string,
): string | null {
  const normalized = repoRelativePath.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!normalized) return null;
  if (!projectPrefix) return normalized;
  const hasPrefix =
    process.platform === 'win32'
      ? normalized.toLowerCase().startsWith(projectPrefix.toLowerCase())
      : normalized.startsWith(projectPrefix);
  if (!hasPrefix) return null;
  return normalized.slice(projectPrefix.length) || null;
}
