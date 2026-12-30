import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { HarnessPresetsService } from '../src/harness/harness-presets.service';
import { WorktreesService } from '../src/worktrees/worktrees.service';
import type { SessionWorktree } from '../src/worktrees/worktree.types';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function createRepo(): { baseDir: string; repoDir: string } {
  const baseDir = mkdtempSync(path.join(os.tmpdir(), 'dev-brain-worktree-merge-'));
  const repoDir = path.join(baseDir, 'repo');
  mkdirSync(repoDir, { recursive: true });
  git(repoDir, 'init', '-b', 'main');
  git(repoDir, 'config', 'user.email', 'test@example.com');
  git(repoDir, 'config', 'user.name', 'Test User');
  git(repoDir, 'config', 'commit.gpgsign', 'false');
  return { baseDir, repoDir };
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

function createService(baseDir: string): WorktreesService {
  return new WorktreesService({
    getDataDir: () => baseDir,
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

async function assertBadRequest(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  await assert.rejects(promise, (error: any) => {
    assert.equal(error?.getStatus?.() ?? error?.status, 400);
    assert.match(String(error?.message ?? ''), pattern);
    return true;
  });
}

test('merge сохраняет staged/unstaged/untracked/бинарные правки поверх squash-коммита', async () => {
  const { baseDir, repoDir } = createRepo();
  try {
    write(repoDir, 'base.txt', 'base\n');
    write(repoDir, 'staged.txt', 'staged-old\n');
    write(repoDir, 'unstaged.txt', 'unstaged-old\n');
    write(repoDir, 'bin.dat', Buffer.from([0, 1, 2, 3]));
    commitAll(repoDir, 'init');

    git(repoDir, 'checkout', '-b', 'dev-brain/test-branch');
    write(repoDir, 'base.txt', 'base-from-branch\n');
    write(repoDir, 'branch-new.txt', 'from-branch\n');
    commitAll(repoDir, 'branch work');
    git(repoDir, 'checkout', 'main');

    const binaryUser = Buffer.from([9, 8, 7, 6, 0, 5]);
    write(repoDir, 'staged.txt', 'staged-user\n');
    git(repoDir, 'add', 'staged.txt');
    write(repoDir, 'unstaged.txt', 'unstaged-user\n');
    write(repoDir, 'bin.dat', binaryUser);
    write(repoDir, 'notes/user-untracked.txt', 'untracked-user\n');

    const service = createService(baseDir);
    const result = await service.merge({
      projectPath: repoDir,
      worktree: worktreeStub('dev-brain/test-branch'),
      commitMessage: 'feat(test): merge branch (t-1)',
    });

    assert.equal(result.merged, true);
    assert.equal(result.alreadyMerged, false);
    assert.ok(result.commitHash);

    // Squash-коммит содержит только изменения ветки.
    const committedFiles = git(repoDir, 'diff', '--name-only', 'HEAD~1', 'HEAD')
      .split(/\r?\n/)
      .filter(Boolean)
      .sort();
    assert.deepEqual(committedFiles, ['base.txt', 'branch-new.txt']);
    assert.equal(git(repoDir, 'log', '-1', '--format=%s'), 'feat(test): merge branch (t-1)');
    assert.equal(readFileSync(path.join(repoDir, 'base.txt'), 'utf8'), 'base-from-branch\n');
    assert.equal(readFileSync(path.join(repoDir, 'branch-new.txt'), 'utf8'), 'from-branch\n');

    // Правки пользователя перенесены поверх нового HEAD и остались незакоммиченными.
    assert.equal(readFileSync(path.join(repoDir, 'staged.txt'), 'utf8'), 'staged-user\n');
    assert.equal(readFileSync(path.join(repoDir, 'unstaged.txt'), 'utf8'), 'unstaged-user\n');
    assert.deepEqual(readFileSync(path.join(repoDir, 'bin.dat')), binaryUser);
    assert.equal(
      readFileSync(path.join(repoDir, 'notes/user-untracked.txt'), 'utf8'),
      'untracked-user\n',
    );
    assert.equal(git(repoDir, 'diff', '--cached', '--name-only'), 'staged.txt');
    assert.equal(git(repoDir, 'diff', '--name-only'), 'bin.dat\nunstaged.txt');
    assert.equal(git(repoDir, 'status', '--porcelain', 'notes/user-untracked.txt'), '?? notes/user-untracked.txt');
    assert.equal(git(repoDir, 'stash', 'list'), '');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('merge отклоняется без изменений при пересечении правок пользователя с веткой', async () => {
  const { baseDir, repoDir } = createRepo();
  try {
    write(repoDir, 'shared.txt', 'base\n');
    write(repoDir, 'user.txt', 'user-old\n');
    commitAll(repoDir, 'init');

    git(repoDir, 'checkout', '-b', 'dev-brain/overlap-branch');
    write(repoDir, 'shared.txt', 'from-branch\n');
    commitAll(repoDir, 'branch work');
    git(repoDir, 'checkout', 'main');
    const beforeHead = git(repoDir, 'rev-parse', 'HEAD');

    write(repoDir, 'shared.txt', 'user-local\n');
    write(repoDir, 'user.txt', 'user-local-other\n');

    const service = createService(baseDir);
    await assertBadRequest(
      service.merge({
        projectPath: repoDir,
        worktree: worktreeStub('dev-brain/overlap-branch'),
        commitMessage: 'feat(test): merge (t-2)',
      }),
      /пересекаются с изменениями ветки.*shared\.txt/,
    );

    assert.equal(git(repoDir, 'rev-parse', 'HEAD'), beforeHead);
    assert.ok(git(repoDir, 'branch', '--list', 'dev-brain/overlap-branch'));
    assert.equal(readFileSync(path.join(repoDir, 'shared.txt'), 'utf8'), 'user-local\n');
    assert.equal(readFileSync(path.join(repoDir, 'user.txt'), 'utf8'), 'user-local-other\n');
    assert.equal(git(repoDir, 'stash', 'list'), '');
    assert.equal(git(repoDir, 'status', '--porcelain'), 'M shared.txt\n M user.txt');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('при конфликте squash основная папка откатывается, правки пользователя возвращаются из stash', async () => {
  const { baseDir, repoDir } = createRepo();
  try {
    write(repoDir, 'shared.txt', 'base\n');
    write(repoDir, 'user.txt', 'user-old\n');
    write(repoDir, 'staged.txt', 'staged-old\n');
    commitAll(repoDir, 'init');

    git(repoDir, 'checkout', '-b', 'dev-brain/conflict-branch');
    write(repoDir, 'shared.txt', 'from-branch\n');
    commitAll(repoDir, 'branch work');
    git(repoDir, 'checkout', 'main');
    write(repoDir, 'shared.txt', 'from-main\n');
    commitAll(repoDir, 'main work');
    const beforeHead = git(repoDir, 'rev-parse', 'HEAD');

    write(repoDir, 'user.txt', 'user-local\n');
    write(repoDir, 'staged.txt', 'staged-local\n');
    git(repoDir, 'add', 'staged.txt');
    write(repoDir, 'untracked.txt', 'untracked-local\n');

    const service = createService(baseDir);
    await assertBadRequest(
      service.merge({
        projectPath: repoDir,
        worktree: worktreeStub('dev-brain/conflict-branch'),
        commitMessage: 'feat(test): merge (t-3)',
      }),
      /Не удалось вмержить ветку dev-brain\/conflict-branch/,
    );

    assert.equal(git(repoDir, 'rev-parse', 'HEAD'), beforeHead);
    assert.equal(readFileSync(path.join(repoDir, 'shared.txt'), 'utf8'), 'from-main\n');
    assert.equal(readFileSync(path.join(repoDir, 'user.txt'), 'utf8'), 'user-local\n');
    assert.equal(readFileSync(path.join(repoDir, 'staged.txt'), 'utf8'), 'staged-local\n');
    assert.equal(readFileSync(path.join(repoDir, 'untracked.txt'), 'utf8'), 'untracked-local\n');
    assert.equal(git(repoDir, 'diff', '--cached', '--name-only'), 'staged.txt');
    assert.equal(git(repoDir, 'diff', '--name-only'), 'user.txt');
    assert.equal(git(repoDir, 'stash', 'list'), '');
    assert.ok(git(repoDir, 'branch', '--list', 'dev-brain/conflict-branch'));
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('alreadyMerged не трогает правки пользователя и не создаёт stash', async () => {
  const { baseDir, repoDir } = createRepo();
  try {
    write(repoDir, 'user.txt', 'user-old\n');
    commitAll(repoDir, 'init');
    git(repoDir, 'branch', 'dev-brain/merged-branch');
    write(repoDir, 'user.txt', 'user-local\n');
    write(repoDir, 'untracked.txt', 'untracked-local\n');
    const beforeHead = git(repoDir, 'rev-parse', 'HEAD');

    const service = createService(baseDir);
    const result = await service.merge({
      projectPath: repoDir,
      worktree: worktreeStub('dev-brain/merged-branch'),
      commitMessage: 'feat(test): merge (t-4)',
    });

    assert.equal(result.merged, true);
    assert.equal(result.alreadyMerged, true);
    assert.equal(git(repoDir, 'rev-parse', 'HEAD'), beforeHead);
    assert.equal(readFileSync(path.join(repoDir, 'user.txt'), 'utf8'), 'user-local\n');
    assert.equal(readFileSync(path.join(repoDir, 'untracked.txt'), 'utf8'), 'untracked-local\n');
    assert.equal(git(repoDir, 'stash', 'list'), '');
    assert.equal(existsSync(path.join(repoDir, '.git', 'SQUASH_MSG')), false);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});
