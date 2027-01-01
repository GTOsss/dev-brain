import { existsSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  ConflictStore,
  createWorktreeConflictState,
  toFileDetails,
} from './worktree-conflict';
import { tryMergeTree, tryMergeTreeWithBase } from './worktree-merge.engine';
import {
  commitTreeObject,
  createWorkingTreeSnapshot,
  diffNameStatus,
  execSnapshotGit,
  resolveProjectPrefix,
  stripRepoPrefix,
} from './worktree-snapshot';
import {
  mapCommitFileStatus,
} from '../projects/project-git.service';
import type {
  SessionWorktree,
  WorktreeConflictFileDetails,
  WorktreeMergePreview,
  WorktreePreviewCommit,
  WorktreePreviewFileEntry,
} from './worktree.types';

const RECENT_COMMITS_LIMIT = 8;

export interface WorktreeMergePreviewInput {
  projectPath: string;
  projectId?: string | null;
  sessionId: string;
  worktree: SessionWorktree;
  commitMessage: string;
  existingConflictId?: string | null;
}

interface PreviewState {
  repoRoot: string;
  projectPrefix: string;
  baseBranch: string | null;
  baseRef: string | null;
  currentHead: string;
  effectiveTip: string;
  snapshotBase: string | null;
  snapshotMode: boolean;
  hasChanges: boolean;
  branchConflicts: string[];
  branchAutoTree: string | null;
  workingCopyConflicts: string[];
  workingCopyAutoTree: string | null;
  workingCopyCommit: string | null;
  workingCopySnapshot: string | null;
  resultCommit: string | null;
  squashFiles: WorktreePreviewFileEntry[];
}

async function revParseCommit(cwd: string, ref: string): Promise<string | null> {
  try {
    return (
      (await execSnapshotGit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd)).trim() ||
      null
    );
  } catch {
    return null;
  }
}

async function revParseTree(cwd: string, ref: string): Promise<string | null> {
  try {
    return (
      (await execSnapshotGit(['rev-parse', '--verify', '--quiet', `${ref}^{tree}`], cwd)).trim() ||
      null
    );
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

async function resolveBaseBranch(worktree: SessionWorktree, projectPath: string): Promise<string | null> {
  if (worktree.baseBranch) return worktree.baseBranch;
  try {
    return (await execSnapshotGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], projectPath)).trim() || null;
  } catch {
    return null;
  }
}

function mapPreviewFiles(
  entries: Array<{ repoPath: string; repoOldPath?: string; letter: string }>,
  projectPrefix: string,
): WorktreePreviewFileEntry[] {
  const files: WorktreePreviewFileEntry[] = [];
  for (const entry of entries) {
    const filePath = stripRepoPrefix(entry.repoPath, projectPrefix);
    if (!filePath) continue;
    const oldPath = entry.repoOldPath
      ? stripRepoPrefix(entry.repoOldPath, projectPrefix) ?? undefined
      : undefined;
    files.push({
      path: filePath,
      ...(oldPath && oldPath !== filePath ? { oldPath } : {}),
      status: mapCommitFileStatus(entry.letter) as WorktreePreviewFileEntry['status'],
    });
  }
  files.sort((a, b) =>
    a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }),
  );
  return files;
}

async function computePreviewState(input: WorktreeMergePreviewInput): Promise<PreviewState> {
  const repoRoot = await resolveRepoRoot(input.projectPath);
  const projectPrefix = await resolveProjectPrefix(input.projectPath);
  const baseBranch = await resolveBaseBranch(input.worktree, input.projectPath);
  const baseRef = baseBranch ? `refs/heads/${baseBranch}` : null;
  const branchRef = `refs/heads/${input.worktree.branch}`;
  const branchTip = await revParseCommit(repoRoot, branchRef);
  if (!branchTip) throw new Error(`Ветка worktree не найдена: ${input.worktree.branch}`);
  const currentHead =
    (baseRef ? await revParseCommit(repoRoot, baseRef) : null) ??
    (await revParseCommit(repoRoot, 'HEAD'));
  if (!currentHead) throw new Error('Не удалось определить HEAD основной ветки');

  const snapshotMode = Boolean(input.worktree.baseSnapshot);
  const snapshotBase = snapshotMode
    ? await revParseCommit(repoRoot, input.worktree.baseSnapshot as string)
    : null;
  if (snapshotMode && !snapshotBase) {
    throw new Error('Снимок рабочей копии для worktree не найден');
  }

  // Будущий авто-коммит worktree: снимок рабочей копии worktree поверх ветки.
  let effectiveTip = branchTip;
  if (input.worktree.path && existsSync(input.worktree.path)) {
    let worktreeRoot: string | null = null;
    try {
      worktreeRoot =
        (await execSnapshotGit(['rev-parse', '--show-toplevel'], input.worktree.path)).trim() ||
        null;
    } catch {
      worktreeRoot = null;
    }
    if (worktreeRoot) {
      const snapshot = await createWorkingTreeSnapshot(worktreeRoot, {
        parent: branchTip,
        commit: true,
        message: `dev-brain: авто-коммит worktree ${input.worktree.branch}`,
      });
      if (snapshot.changed && snapshot.commit) effectiveTip = snapshot.commit;
    }
  }

  let deltaBase: string | null;
  if (snapshotMode) {
    deltaBase = snapshotBase;
  } else if (input.worktree.baseCommit) {
    deltaBase = await revParseCommit(repoRoot, input.worktree.baseCommit);
  } else {
    try {
      deltaBase =
        (
          await execSnapshotGit(
            ['merge-base', baseRef ?? 'HEAD', effectiveTip],
            repoRoot,
          )
        ).trim() || null;
    } catch {
      deltaBase = null;
    }
  }

  const rawFiles = deltaBase
    ? await diffNameStatus(repoRoot, deltaBase, effectiveTip).catch(() => [])
    : [];
  const squashFiles = mapPreviewFiles(rawFiles, projectPrefix);

  let hasChanges = false;
  if (deltaBase) {
    try {
      const count = Number(
        (
          await execSnapshotGit(
            ['rev-list', '--count', effectiveTip, `^${deltaBase}`],
            repoRoot,
          )
        ).trim(),
      );
      hasChanges = count > 0;
    } catch {
      hasChanges = squashFiles.length > 0;
    }
  } else {
    hasChanges = squashFiles.length > 0;
  }
  if (hasChanges && snapshotMode && snapshotBase) {
    const tipTree = await revParseTree(repoRoot, effectiveTip);
    const baseTree = await revParseTree(repoRoot, snapshotBase);
    if (tipTree && baseTree && tipTree === baseTree) hasChanges = false;
  }

  let branchConflicts: string[] = [];
  let branchAutoTree: string | null = null;
  let resultCommit: string | null = null;
  let workingCopyConflicts: string[] = [];
  let workingCopyAutoTree: string | null = null;
  let workingCopyCommit: string | null = null;
  let workingCopySnapshot: string | null = null;
  // eslint-disable-next-line prefer-const

  if (hasChanges) {
    const mergeTree = await tryMergeTreeWithBase(
      repoRoot,
      snapshotMode ? snapshotBase : null,
      currentHead,
      effectiveTip,
    );
    if (mergeTree.kind === 'unsupported') {
      throw new Error('git merge-tree недоступен для предпросмотра слияния — обновите git');
    }
    if (mergeTree.kind === 'conflict') {
      branchConflicts = mergeTree.conflicts;
      branchAutoTree = mergeTree.tree ?? null;
    } else {
      branchAutoTree = mergeTree.tree;
      const headTree = await revParseTree(repoRoot, currentHead);
      if (mergeTree.tree !== headTree) {
        resultCommit = await commitTreeObject(
          repoRoot,
          mergeTree.tree,
          currentHead,
          input.commitMessage,
        );
      }
    }

    if (branchConflicts.length === 0 && resultCommit) {
      const working = await createWorkingTreeSnapshot(repoRoot, {
        parent: currentHead,
        commit: true,
        message: `dev-brain: рабочая копия основной папки (предпросмотр ${input.worktree.branch})`,
      });
      if (working.changed && working.commit) {
        workingCopyCommit = working.commit;
        workingCopySnapshot = working.commit;
        const wcMerge = await tryMergeTree(repoRoot, working.commit, resultCommit);
        if (wcMerge.kind === 'unsupported') {
          throw new Error('git merge-tree недоступен для проверки рабочей копии — обновите git');
        }
        if (wcMerge.kind === 'conflict') {
          workingCopyConflicts = wcMerge.conflicts;
          workingCopyAutoTree = wcMerge.tree ?? null;
        } else {
          workingCopyAutoTree = wcMerge.tree;
        }
      }
    }
  }

  return {
    repoRoot,
    projectPrefix,
    baseBranch,
    baseRef,
    currentHead,
    effectiveTip,
    snapshotBase,
    snapshotMode,
    hasChanges,
    branchConflicts,
    branchAutoTree,
    workingCopyConflicts,
    workingCopyAutoTree,
    workingCopyCommit,
    workingCopySnapshot,
    resultCommit,
    squashFiles,
  };
}

async function loadRecentCommits(
  repoRoot: string,
  ref: string,
): Promise<WorktreePreviewCommit[]> {
  try {
    const output = await execSnapshotGit(
      [
        '-c',
        'core.quotePath=false',
        'log',
        '-n',
        String(RECENT_COMMITS_LIMIT),
        '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s',
        ref,
      ],
      repoRoot,
    );
    const commits: WorktreePreviewCommit[] = [];
    for (const line of output.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const [hash, shortHash, authorName, authorDate, subject] = trimmed.split('\x1f');
      if (!hash) continue;
      commits.push({
        hash,
        shortHash: shortHash || hash.slice(0, 7),
        authorName: authorName || '',
        authorDate: authorDate || '',
        subject: subject || '',
      });
    }
    return commits;
  } catch {
    return [];
  }
}

export async function buildWorktreeMergePreview(
  input: WorktreeMergePreviewInput,
): Promise<WorktreeMergePreview> {
  const state = await computePreviewState(input);
  const recentCommits = state.baseRef
    ? await loadRecentCommits(state.repoRoot, state.baseRef)
    : [];
  const conflicts = Array.from(
    new Set([...state.branchConflicts, ...state.workingCopyConflicts]),
  ).sort();
  return {
    branch: input.worktree.branch,
    baseBranch: state.baseBranch,
    currentHead: state.currentHead,
    baseSnapshot: state.snapshotBase,
    hasChanges: state.hasChanges,
    hasConflicts: conflicts.length > 0,
    conflicts,
    branchConflicts: state.branchConflicts,
    workingCopyConflicts: state.workingCopyConflicts,
    commitMessage: input.commitMessage,
    squashFiles: state.squashFiles,
    recentCommits,
    existingConflictId: input.existingConflictId ?? null,
  };
}

export async function getWorktreeMergePreviewFileDetails(
  input: WorktreeMergePreviewInput,
  rawPath: string,
): Promise<WorktreeConflictFileDetails | null> {
  const filePath = String(rawPath ?? '').trim();
  if (!filePath) return null;
  const state = await computePreviewState(input);
  const branchConflict = state.branchConflicts.length > 0;
  const workingConflict = state.workingCopyConflicts.length > 0;
  if (!branchConflict && !workingConflict) return null;

  const conflicts = branchConflict ? state.branchConflicts : state.workingCopyConflicts;
  const autoTree = branchConflict ? state.branchAutoTree : state.workingCopyAutoTree;
  const store = new ConflictStore(path.join(os.tmpdir(), 'dev-brain-preview-conflicts'));
  const { state: conflictState } = await createWorktreeConflictState({
    store,
    repoRoot: state.repoRoot,
    projectPath: input.projectPath,
    projectId: input.projectId ?? null,
    sessionId: input.sessionId,
    branch: input.worktree.branch,
    baseBranch: state.baseBranch ?? 'HEAD',
    expectedHead: state.currentHead,
    branchHead: state.effectiveTip,
    mergeBase: branchConflict
      ? state.snapshotMode
        ? state.snapshotBase
        : undefined
      : state.currentHead,
    oursRef: branchConflict ? null : state.workingCopyCommit,
    theirsRef: branchConflict ? state.effectiveTip : state.resultCommit,
    worktreePath: input.worktree.path ?? null,
    commitMessage: input.commitMessage,
    conflicts,
    autoTree,
    kind: branchConflict ? 'branch' : 'working-copy',
    targetCommit: branchConflict ? null : state.resultCommit,
    workingCopySnapshot: branchConflict ? null : state.workingCopySnapshot,
    skipSave: true,
  });
  const file = conflictState.files.find((item) => item.path === filePath);
  return file ? toFileDetails(file) : null;
}
