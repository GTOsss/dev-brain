import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { HarnessPresetsService } from '../src/harness/harness-presets.service';
import { WorktreeMergeJobsService } from '../src/worktrees/worktree-merge-jobs.service';
import { saveConflictFile, toConflictSummary } from '../src/worktrees/worktree-conflict';
import type { SessionWorktree } from '../src/worktrees/worktree.types';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function createRepo(): { baseDir: string; repoDir: string; dataDir: string } {
  const baseDir = mkdtempSync(path.join(os.tmpdir(), 'dev-brain-conflict-'));
  const repoDir = path.join(baseDir, 'repo');
  mkdirSync(repoDir, { recursive: true });
  git(repoDir, 'init', '-b', 'main');
  git(repoDir, 'config', 'user.email', 'test@example.com');
  git(repoDir, 'config', 'user.name', 'Test User');
  git(repoDir, 'config', 'commit.gpgsign', 'false');
  return { baseDir, repoDir, dataDir: path.join(baseDir, 'data') };
}

function write(repoDir: string, relativePath: string, content: string | Buffer): void {
  const filePath = path.join(repoDir, relativePath);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
}

function commitAll(repoDir: string, message: string): void {
  git(repoDir, 'add', '-A');
  git(repoDir, 'commit', '-m', message);
}

function createJobs(dataDir: string): WorktreeMergeJobsService {
  return new WorktreeMergeJobsService({
    getDataDir: () => dataDir,
  } as unknown as HarnessPresetsService);
}

function worktreeStub(branch: string, baseBranch = 'main'): SessionWorktree {
  return {
    branch,
    path: null,
    baseBranch,
    baseCommit: null,
    taskId: null,
    createdAt: new Date().toISOString(),
    mergedAt: null,
    missingAt: null,
  };
}

function setupConflict(repoDir: string): string {
  write(repoDir, 'shared.txt', 'line1\nbase\nline3\n');
  write(repoDir, 'auto.txt', 'auto-base\n');
  commitAll(repoDir, 'init');
  git(repoDir, 'checkout', '-b', 'dev-brain/conflict-branch');
  write(repoDir, 'shared.txt', 'line1\ntheirs\nline3\n');
  write(repoDir, 'auto.txt', 'auto-theirs\n');
  write(repoDir, 'branch-only.txt', 'branch new\n');
  commitAll(repoDir, 'branch work');
  git(repoDir, 'checkout', 'main');
  write(repoDir, 'shared.txt', 'line1\nours\nline3\n');
  commitAll(repoDir, 'main work');
  return git(repoDir, 'rev-parse', 'HEAD');
}

test('конфликт создаёт сохраняемое состояние, разрешается и завершается squash-коммитом', async () => {
  const { baseDir, repoDir, dataDir } = createRepo();
  try {
    const expectedHead = setupConflict(repoDir);
    const jobs = createJobs(dataDir);
    const worktree = worktreeStub('dev-brain/conflict-branch');
    const started = await jobs.startJob({
      sessionId: 's-conflict',
      projectId: 'p-1',
      projectPath: repoDir,
      worktree,
      commitMessage: 'feat(test): resolved merge (t-1)',
    });
    const finished = await jobs.waitForJob(repoDir, started.jobId);
    assert.equal(finished.stage, 'failed');
    assert.equal(finished.error?.code, 'CONFLICT');
    const details = finished.error?.details as { conflictId?: string; conflicts?: string[] };
    assert.ok(details?.conflictId);
    assert.deepEqual(details?.conflicts, ['shared.txt']);
    assert.equal(git(repoDir, 'rev-parse', 'HEAD'), expectedHead);
    assert.equal(readFileSync(path.join(repoDir, 'shared.txt'), 'utf8'), 'line1\nours\nline3\n');
    assert.equal(existsSync(path.join(repoDir, 'branch-only.txt')), false);

    const state = await jobs.readConflict(repoDir, details.conflictId as string);
    assert.ok(state);
    const summary = toConflictSummary(state!);
    assert.equal(summary.totalFiles, 1);
    assert.equal(summary.resolvedFiles, 0);
    assert.ok(summary.conflictCount >= 1);
    const autoFile = summary.files.find((file) => file.path === 'branch-only.txt');
    assert.equal(autoFile?.autoMerged, true);
    const conflictFile = summary.files.find((file) => file.path === 'shared.txt');
    assert.equal(conflictFile?.conflictType, 'content');

    const fileResult = await jobs.conflictStore().read(repoDir, details.conflictId as string);
    const stored = fileResult!.files.find((file) => file.path === 'shared.txt')!;
    assert.equal(stored.ours, 'line1\nours\nline3\n');
    assert.equal(stored.theirs, 'line1\ntheirs\nline3\n');
    assert.ok(stored.blocks.length >= 1);
    assert.match(stored.result ?? '', /<<<<<<< /);

    const saved = await saveConflictFile(jobs.conflictStore(), fileResult!, {
      path: 'shared.txt',
      content: 'line1\nresolved\nline3\n',
      resolved: true,
    });
    assert.equal(saved.file.status, 'resolved');

    const completeStarted = await jobs.startJob({
      sessionId: 's-conflict',
      projectId: 'p-1',
      projectPath: repoDir,
      worktree,
      commitMessage: 'feat(test): resolved merge (t-1)',
      mode: 'complete',
      conflictId: details.conflictId as string,
      expectedHead: state!.expectedHead,
    });
    const completed = await jobs.waitForJob(repoDir, completeStarted.jobId);
    assert.equal(completed.stage, 'done');
    assert.equal(completed.result?.merged, true);
    assert.equal(readFileSync(path.join(repoDir, 'shared.txt'), 'utf8'), 'line1\nresolved\nline3\n');
    assert.equal(readFileSync(path.join(repoDir, 'branch-only.txt'), 'utf8'), 'branch new\n');
    assert.equal(readFileSync(path.join(repoDir, 'auto.txt'), 'utf8'), 'auto-theirs\n');
    assert.equal(git(repoDir, 'log', '-1', '--format=%s'), 'feat(test): resolved merge (t-1)');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('конфликты add/add, modify/delete, delete/modify и binary разрешаются и завершаются', async () => {
  const { baseDir, repoDir, dataDir } = createRepo();
  try {
    write(repoDir, 'moddel.txt', 'base\n');
    write(repoDir, 'delmod.txt', 'base\n');
    write(repoDir, 'bin.dat', Buffer.from([0, 1, 2, 3]));
    commitAll(repoDir, 'init');
    git(repoDir, 'checkout', '-b', 'dev-brain/mixed-branch');
    write(repoDir, 'moddel.txt', 'branch edit\n');
    git(repoDir, 'rm', 'delmod.txt');
    write(repoDir, 'bin.dat', Buffer.from([0, 9, 9, 9]));
    write(repoDir, 'add.txt', 'theirs add\n');
    commitAll(repoDir, 'branch work');
    git(repoDir, 'checkout', 'main');
    git(repoDir, 'rm', 'moddel.txt');
    write(repoDir, 'delmod.txt', 'main edit\n');
    write(repoDir, 'bin.dat', Buffer.from([0, 4, 4, 4]));
    write(repoDir, 'add.txt', 'ours add\n');
    commitAll(repoDir, 'main work');

    const jobs = createJobs(dataDir);
    const worktree = worktreeStub('dev-brain/mixed-branch');
    const started = await jobs.startJob({
      sessionId: 's-mixed',
      projectId: 'p-1',
      projectPath: repoDir,
      worktree,
      commitMessage: 'feat(test): mixed (t-3)',
    });
    const finished = await jobs.waitForJob(repoDir, started.jobId);
    assert.equal(finished.error?.code, 'CONFLICT');
    const conflictId = (finished.error?.details as { conflictId?: string })?.conflictId as string;
    assert.ok(conflictId);
    const state = await jobs.readConflict(repoDir, conflictId);
    assert.ok(state);
    const summary = toConflictSummary(state!);
    const byPath = new Map(summary.files.map((file) => [file.path, file]));
    assert.equal(byPath.get('add.txt')?.conflictType, 'add/add');
    assert.equal(byPath.get('moddel.txt')?.conflictType, 'delete/modify');
    assert.equal(byPath.get('delmod.txt')?.conflictType, 'modify/delete');
    assert.equal(byPath.get('bin.dat')?.conflictType, 'binary');
    assert.equal(byPath.get('bin.dat')?.binary, true);

    const store = jobs.conflictStore();
    let current = state!;
    current = (
      await saveConflictFile(store, current, {
        path: 'add.txt',
        content: 'combined add\n',
        resolved: true,
      })
    ).state;
    current = (
      await saveConflictFile(store, current, {
        path: 'moddel.txt',
        deleted: true,
        resolved: true,
      })
    ).state;
    current = (
      await saveConflictFile(store, current, {
        path: 'delmod.txt',
        content: 'main edit\n',
        resolved: true,
      })
    ).state;
    current = (
      await saveConflictFile(store, current, {
        path: 'bin.dat',
        choice: 'ours',
        resolved: true,
      })
    ).state;

    const completeStarted = await jobs.startJob({
      sessionId: 's-mixed',
      projectId: 'p-1',
      projectPath: repoDir,
      worktree,
      commitMessage: 'feat(test): mixed (t-3)',
      mode: 'complete',
      conflictId,
      expectedHead: current.expectedHead,
    });
    const completed = await jobs.waitForJob(repoDir, completeStarted.jobId);
    assert.equal(completed.stage, 'done', JSON.stringify(completed.error));
    assert.equal(completed.result?.merged, true);
    assert.equal(readFileSync(path.join(repoDir, 'add.txt'), 'utf8'), 'combined add\n');
    assert.equal(existsSync(path.join(repoDir, 'moddel.txt')), false);
    assert.equal(readFileSync(path.join(repoDir, 'delmod.txt'), 'utf8'), 'main edit\n');
    assert.deepEqual(readFileSync(path.join(repoDir, 'bin.dat')), Buffer.from([0, 4, 4, 4]));
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('завершение конфликта отклоняется как устаревшее, если основная ветка ушла вперёд', async () => {
  const { baseDir, repoDir, dataDir } = createRepo();
  try {
    setupConflict(repoDir);
    const jobs = createJobs(dataDir);
    const worktree = worktreeStub('dev-brain/conflict-branch');
    const started = await jobs.startJob({
      sessionId: 's-stale',
      projectId: 'p-1',
      projectPath: repoDir,
      worktree,
      commitMessage: 'feat(test): stale (t-2)',
    });
    const finished = await jobs.waitForJob(repoDir, started.jobId);
    const conflictId = (finished.error?.details as { conflictId?: string })?.conflictId as string;
    assert.ok(conflictId);
    const state = await jobs.readConflict(repoDir, conflictId);
    assert.ok(state);
    const store = jobs.conflictStore();
    await saveConflictFile(store, state!, {
      path: 'shared.txt',
      content: 'line1\nresolved\nline3\n',
      resolved: true,
    });
    write(repoDir, 'main-extra.txt', 'main moved\n');
    commitAll(repoDir, 'main moved');
    const movedHead = git(repoDir, 'rev-parse', 'HEAD');

    const completeStarted = await jobs.startJob({
      sessionId: 's-stale',
      projectId: 'p-1',
      projectPath: repoDir,
      worktree,
      commitMessage: 'feat(test): stale (t-2)',
      mode: 'complete',
      conflictId,
      expectedHead: state!.expectedHead,
    });
    const completed = await jobs.waitForJob(repoDir, completeStarted.jobId);
    assert.equal(completed.stage, 'failed');
    assert.equal(completed.error?.code, 'CONFLICT_STALE');
    assert.equal(completed.error?.recoverable, true);
    assert.equal(git(repoDir, 'rev-parse', 'HEAD'), movedHead);
    assert.ok(await jobs.readConflict(repoDir, conflictId));
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});
