import { existsSync } from 'fs';
import * as path from 'path';
import {
  mapCommitFileStatus,
  normalizeRelativePath,
  parseUnifiedDiff,
} from '../projects/project-git.service';
import type { ProjectGitFileDiff } from '../projects/project-git.service';
import {
  createWorkingTreeSnapshot,
  diffNameStatus,
  execSnapshotGit,
  resolveProjectPrefix,
  stripRepoPrefix,
} from './worktree-snapshot';
import type {
  SessionWorktree,
  WorktreeDiffContents,
  WorktreeDiffSummary,
  WorktreePreviewFileEntry,
} from './worktree.types';

const MAX_CONTENTS_BYTES = 16 * 1024 * 1024;
const MAX_CONTENTS_CHARS = 2 * 1024 * 1024;

export interface WorktreeDiffRange {
  repoRoot: string;
  projectPrefix: string;
  base: string | null;
  target: string | null;
  baseBranch: string | null;
  merged: boolean;
  mergedCommit: string | null;
  available: boolean;
}

async function revParseIn(cwd: string, ref: string): Promise<string | null> {
  try {
    return (await execSnapshotGit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd)).trim() || null;
  } catch {
    return null;
  }
}

async function resolveRepoRoot(projectPath: string): Promise<string> {
  try {
    return (await execSnapshotGit(['rev-parse', '--show-toplevel'], projectPath)).trim() || projectPath;
  } catch {
    return projectPath;
  }
}

async function branchTip(repoRoot: string, branch: string): Promise<string | null> {
  return revParseIn(repoRoot, `refs/heads/${branch}`);
}

async function workingTreeTarget(
  worktree: SessionWorktree,
  repoRoot: string,
): Promise<string | null> {
  const branchHead = await branchTip(repoRoot, worktree.branch);
  if (!worktree.path || !existsSync(worktree.path)) {
    return branchHead;
  }
  let worktreeRoot: string | null = null;
  try {
    worktreeRoot =
      (await execSnapshotGit(['rev-parse', '--show-toplevel'], worktree.path)).trim() || null;
  } catch {
    worktreeRoot = null;
  }
  if (!worktreeRoot) return branchHead;
  const parent = branchHead ?? (await revParseIn(repoRoot, 'HEAD'));
  if (!parent) return branchHead;
  try {
    const snapshot = await createWorkingTreeSnapshot(worktreeRoot, {
      parent,
      commit: false,
    });
    return snapshot.tree;
  } catch {
    return branchHead;
  }
}

/**
 * Определяет базу и цель diff ветки worktree:
 * - активная ветка: от `baseSnapshot` (или baseCommit/merge-base) до рабочей
 *   копии worktree (включая untracked);
 * - после мержа: diff squash-коммита `mergedCommit^..mergedCommit`.
 */
export async function resolveWorktreeDiffRange(
  projectPath: string,
  worktree: SessionWorktree,
): Promise<WorktreeDiffRange> {
  const repoRoot = await resolveRepoRoot(projectPath);
  const projectPrefix = await resolveProjectPrefix(projectPath);
  const merged = Boolean(worktree.mergedAt);
  if (merged) {
    const mergedCommit = worktree.mergedCommit ?? null;
    let base: string | null = null;
    if (mergedCommit) {
      try {
        base =
          (await execSnapshotGit(['rev-parse', '--verify', '--quiet', `${mergedCommit}^`], repoRoot)).trim() ||
          null;
      } catch {
        base = null;
      }
    }
    return {
      repoRoot,
      projectPrefix,
      base,
      target: mergedCommit,
      baseBranch: worktree.baseBranch ?? null,
      merged: true,
      mergedCommit,
      available: Boolean(base && mergedCommit),
    };
  }

  let base: string | null = worktree.baseSnapshot ?? worktree.baseCommit ?? null;
  if (!base && worktree.baseBranch) {
    try {
      base =
        (
          await execSnapshotGit(
            ['merge-base', `refs/heads/${worktree.baseBranch}`, `refs/heads/${worktree.branch}`],
            repoRoot,
          )
        ).trim() || null;
    } catch {
      base = null;
    }
  }
  const target = await workingTreeTarget(worktree, repoRoot);
  return {
    repoRoot,
    projectPrefix,
    base,
    target,
    baseBranch: worktree.baseBranch ?? null,
    merged: false,
    mergedCommit: null,
    available: Boolean(base && target),
  };
}

function toFileEntry(
  entry: { repoPath: string; repoOldPath?: string; letter: string },
  projectPrefix: string,
): WorktreePreviewFileEntry | null {
  const filePath = stripRepoPrefix(entry.repoPath, projectPrefix);
  if (!filePath) return null;
  const oldPath = entry.repoOldPath
    ? stripRepoPrefix(entry.repoOldPath, projectPrefix) ?? undefined
    : undefined;
  return {
    path: filePath,
    ...(oldPath && oldPath !== filePath ? { oldPath } : {}),
    status: mapCommitFileStatus(entry.letter) as WorktreePreviewFileEntry['status'],
  };
}

export async function listWorktreeDiffFiles(
  range: WorktreeDiffRange,
): Promise<WorktreePreviewFileEntry[]> {
  if (!range.available || !range.base || !range.target) return [];
  const raw = await diffNameStatus(range.repoRoot, range.base, range.target);
  const files = raw
    .map((entry) => toFileEntry(entry, range.projectPrefix))
    .filter((entry): entry is WorktreePreviewFileEntry => Boolean(entry));
  files.sort((a, b) =>
    a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }),
  );
  return files;
}

export async function getWorktreeDiffSummary(
  projectPath: string,
  worktree: SessionWorktree,
): Promise<WorktreeDiffSummary> {
  const range = await resolveWorktreeDiffRange(projectPath, worktree);
  const files = await listWorktreeDiffFiles(range);
  return {
    available: range.available,
    branch: worktree.branch,
    baseBranch: range.baseBranch,
    base: range.base,
    target: range.target,
    merged: range.merged,
    mergedCommit: range.mergedCommit,
    files,
  };
}

async function findRepoTargets(
  range: WorktreeDiffRange,
  relativePath: string,
): Promise<{ repoPath: string; repoOldPath?: string; oldPath?: string; status: WorktreePreviewFileEntry['status'] } | null> {
  if (!range.available || !range.base || !range.target) return null;
  const raw = await diffNameStatus(range.repoRoot, range.base, range.target);
  for (const entry of raw) {
    const mapped = toFileEntry(entry, range.projectPrefix);
    if (mapped && mapped.path === relativePath) {
      return {
        repoPath: entry.repoPath,
        ...(entry.repoOldPath ? { repoOldPath: entry.repoOldPath } : {}),
        ...(mapped.oldPath ? { oldPath: mapped.oldPath } : {}),
        status: mapped.status,
      };
    }
  }
  return null;
}

export async function getWorktreeFileDiff(
  projectPath: string,
  worktree: SessionWorktree,
  rawPath: string,
): Promise<ProjectGitFileDiff> {
  const relativePath = normalizeRelativePath(rawPath);
  const range = await resolveWorktreeDiffRange(projectPath, worktree);
  if (!range.available || !range.base || !range.target) {
    return {
      path: relativePath,
      status: 'modified',
      binary: false,
      truncated: false,
      additions: 0,
      deletions: 0,
      hunks: [],
      notice: 'Diff ветки недоступен.',
    };
  }
  const targets = await findRepoTargets(range, relativePath);
  if (!targets) throw new Error(`Файл не найден среди изменений ветки: ${relativePath}`);
  const pathspec =
    targets.repoOldPath && targets.repoOldPath !== targets.repoPath
      ? [targets.repoOldPath, targets.repoPath]
      : [targets.repoPath];
  let output = '';
  try {
    output = await execSnapshotGit(
      [
        '-c',
        'core.quotePath=false',
        '--literal-pathspecs',
        'diff',
        '--no-color',
        '--no-ext-diff',
        '--unified=3',
        '-M',
        range.base,
        range.target,
        '--',
        ...pathspec,
      ],
      range.repoRoot,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Не удалось получить diff файла: ${message}`);
  }
  const parsed = parseUnifiedDiff(output);
  const status = targets.status;
  return {
    path: relativePath,
    ...(targets.oldPath ? { oldPath: targets.oldPath } : {}),
    status,
    binary: parsed.binary,
    truncated: parsed.truncated,
    additions: parsed.additions,
    deletions: parsed.deletions,
    hunks: parsed.hunks,
    notice: parsed.truncated
      ? 'Diff слишком большой — показана только часть изменений.'
      : null,
  };
}

export async function getWorktreeFileDiffContents(
  projectPath: string,
  worktree: SessionWorktree,
  rawPath: string,
): Promise<WorktreeDiffContents> {
  const relativePath = normalizeRelativePath(rawPath);
  const range = await resolveWorktreeDiffRange(projectPath, worktree);
  if (!range.available || !range.base || !range.target) {
    return {
      path: relativePath,
      status: 'modified',
      binary: false,
      truncated: false,
      oldContent: '',
      newContent: '',
      notice: 'Diff ветки недоступен.',
    };
  }
  const targets = await findRepoTargets(range, relativePath);
  if (!targets) throw new Error(`Файл не найден среди изменений ветки: ${relativePath}`);
  const status = targets.status;
  const readRevision = async (
    spec: string,
  ): Promise<{ content: string; binary: boolean; truncated: boolean }> => {
    try {
      const size = Number((await execSnapshotGit(['cat-file', '-s', spec], range.repoRoot)).trim());
      if (Number.isFinite(size) && size > MAX_CONTENTS_BYTES) {
        return { content: '', binary: false, truncated: true };
      }
    } catch {
      return { content: '', binary: false, truncated: false };
    }
    try {
      const content = await execSnapshotGit(['-c', 'core.quotePath=false', 'show', spec], range.repoRoot);
      if (content.includes('\u0000')) {
        return { content: '', binary: true, truncated: false };
      }
      if (content.length > MAX_CONTENTS_CHARS) {
        return {
          content: content.slice(0, MAX_CONTENTS_CHARS),
          binary: false,
          truncated: true,
        };
      }
      return { content, binary: false, truncated: false };
    } catch {
      return { content: '', binary: false, truncated: true };
    }
  };
  const oldRepoPath = targets.repoOldPath ?? targets.repoPath;
  const [oldResult, newResult] = await Promise.all([
    readRevision(`${range.base}:${oldRepoPath}`),
    readRevision(`${range.target}:${targets.repoPath}`),
  ]);
  const binary = oldResult.binary || newResult.binary;
  const truncated = oldResult.truncated || newResult.truncated;
  return {
    path: relativePath,
    ...(targets.oldPath ? { oldPath: targets.oldPath } : {}),
    status,
    binary,
    truncated,
    oldContent: binary ? '' : oldResult.content,
    newContent: binary ? '' : newResult.content,
    notice:
      truncated && !binary
        ? 'Файл слишком большой — показана только часть содержимого.'
        : null,
  };
}

export function joinRepoPath(prefix: string, relativePath: string): string {
  return prefix ? `${prefix}${relativePath}` : relativePath;
}

export function toAbsoluteRepoPath(repoRoot: string, repoPath: string): string {
  return path.resolve(repoRoot, ...repoPath.split('/'));
}
