import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { HarnessPresetsService } from '../src/harness/harness-presets.service';
import {
  MergeJobError,
  isPidAlive,
} from '../src/worktrees/worktree-merge.engine';
import { WorktreeMergeJobsService } from '../src/worktrees/worktree-merge-jobs.service';
import type { SessionWorktree, WorktreeMergeJob } from '../src/worktrees/worktree.types';
import { SessionsService } from '../src/sessions/sessions.service';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function createRepo(): { baseDir: string; repoDir: string; dataDir: string } {
  const baseDir = mkdtempSync(path.join(os.tmpdir(), 'dev-brain-worktree-jobs-'));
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

function worktreeStub(branch: string, baseBranch = 'main', wtPath: string | null = null): SessionWorktree {
  return {
    branch,
    path: wtPath,
    baseBranch,
    baseCommit: null,
    taskId: null,
    createdAt: new Date().toISOString(),
    mergedAt: null,
    missingAt: null,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 15000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error('waitFor timeout');
    await sleep(50);
  }
}

test('detached worker: squash-мерж сохраняет правки пользователя, пишет журнал и лог', async () => {
  const { baseDir, repoDir, dataDir } = createRepo();
  try {
    write(repoDir, 'base.txt', 'base\n');
    write(repoDir, 'staged.txt', 'staged-old\n');
    write(repoDir, 'unstaged.txt', 'unstaged-old\n');
    commitAll(repoDir, 'init');

    git(repoDir, 'checkout', '-b', 'dev-brain/worker-branch');
    write(repoDir, 'base.txt', 'from-branch\n');
    write(repoDir, 'branch-new.txt', 'new\n');
    commitAll(repoDir, 'branch work');
    git(repoDir, 'checkout', 'main');

    write(repoDir, 'staged.txt', 'staged-user\n');
    git(repoDir, 'add', 'staged.txt');
    write(repoDir, 'unstaged.txt', 'unstaged-user\n');
    write(repoDir, 'notes/untracked.txt', 'untracked-user\n');

    const jobs = createJobs(dataDir);
    const started = await jobs.startJob({
      sessionId: 's-1',
      projectPath: repoDir,
      worktree: worktreeStub('dev-brain/worker-branch'),
      commitMessage: 'feat(test): worker merge (t-1)',
    });
    assert.equal(started.stage, 'prepared');
    assert.ok(started.jobId);

    const finished = await jobs.waitForJob(repoDir, started.jobId);
    assert.equal(finished.stage, 'done');
    assert.equal(finished.result?.merged, true);
    assert.equal(finished.result?.alreadyMerged, false);
    assert.equal(finished.result?.committedChanges, false);
    assert.ok(finished.result?.commitHash);
    assert.equal(finished.error, null);
    const stages = finished.steps.map((step) => step.stage);
    assert.ok(stages.includes('prepared'));
    assert.ok(stages.includes('squashed'));
    assert.ok(stages.includes('committed'));
    assert.ok(stages.includes('stash_restored'));
    assert.ok(stages.includes('done'));

    assert.equal(readFileSync(path.join(repoDir, 'branch-new.txt'), 'utf8'), 'new\n');
    assert.equal(readFileSync(path.join(repoDir, 'base.txt'), 'utf8'), 'from-branch\n');
    assert.equal(readFileSync(path.join(repoDir, 'staged.txt'), 'utf8'), 'staged-user\n');
    assert.equal(readFileSync(path.join(repoDir, 'unstaged.txt'), 'utf8'), 'unstaged-user\n');
    assert.equal(readFileSync(path.join(repoDir, 'notes/untracked.txt'), 'utf8'), 'untracked-user\n');
    assert.equal(git(repoDir, 'diff', '--cached', '--name-only'), 'staged.txt');
    assert.equal(git(repoDir, 'diff', '--name-only'), 'unstaged.txt');
    assert.equal(git(repoDir, 'stash', 'list'), '');
    assert.equal(git(repoDir, 'log', '-1', '--format=%s'), 'feat(test): worker merge (t-1)');
    // Служебный .dev-brain не должен попадать в незакоммиченные файлы.
    assert.equal(git(repoDir, 'status', '--porcelain', '.dev-brain'), '');
    assert.equal(existsSync(path.join(repoDir, '.git', 'SQUASH_MSG')), false);

    const logPath = path.join(repoDir, '.dev-brain', 'logs', 'worktree-merge.log');
    assert.equal(existsSync(logPath), true);
    const records = readFileSync(logPath, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, any>);
    const attempt = records.find((record) => record.jobId === started.jobId);
    assert.ok(attempt);
    assert.equal(attempt.sessionId, 's-1');
    assert.equal(attempt.branch, 'dev-brain/worker-branch');
    assert.equal(attempt.result.merged, true);
    assert.ok(Array.isArray(attempt.steps));
    assert.equal(typeof attempt.durationMs, 'number');

    // Lock освобождён после завершения.
    assert.equal(await jobs.readLock(repoDir), null);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('прерванный после update-ref worker: восстановление доделывает reset/stash/result', async () => {
  const { baseDir, repoDir, dataDir } = createRepo();
  try {
    write(repoDir, 'base.txt', 'base\n');
    write(repoDir, 'user.txt', 'user-old\n');
    write(repoDir, 'staged.txt', 'staged-old\n');
    commitAll(repoDir, 'init');

    git(repoDir, 'checkout', '-b', 'dev-brain/crash-committed');
    write(repoDir, 'branch.txt', 'from-branch\n');
    commitAll(repoDir, 'branch work');
    git(repoDir, 'checkout', 'main');
    const expectedHead = git(repoDir, 'rev-parse', 'HEAD');

    write(repoDir, 'user.txt', 'user-local\n');
    write(repoDir, 'staged.txt', 'staged-local\n');
    git(repoDir, 'add', 'staged.txt');
    write(repoDir, 'untracked.txt', 'untracked-local\n');

    const jobs = createJobs(dataDir);
    process.env.DEV_BRAIN_MERGE_TEST_CRASH_AT = 'committed';
    let started: WorktreeMergeJob;
    try {
      started = await jobs.startJob({
        sessionId: 's-crash-committed',
        projectPath: repoDir,
        worktree: worktreeStub('dev-brain/crash-committed'),
        commitMessage: 'feat(test): crash committed (t-2)',
      });
    } finally {
      delete process.env.DEV_BRAIN_MERGE_TEST_CRASH_AT;
    }

    const crashed = await waitFor(async () => {
      const job = await jobs.readJob(repoDir, started.jobId);
      if (!job || job.stage !== 'committed' || !job.newCommit) return null;
      if (job.workerPid && isPidAlive(job.workerPid)) return null;
      return job;
    });
    assert.equal(crashed.expectedHead, expectedHead);
    assert.ok(crashed.stashRef);
    assert.equal(git(repoDir, 'rev-parse', 'refs/heads/main'), crashed.newCommit);
    // Рабочая копия ещё не переведена, stash пользователя на месте.
    assert.equal(existsSync(path.join(repoDir, 'branch.txt')), false);
    assert.notEqual(git(repoDir, 'stash', 'list'), '');

    const recovered = await jobs.recoverProjectJobs(repoDir, { waitAlive: true });
    const final = recovered.find((job) => job.jobId === started.jobId);
    assert.ok(final);
    assert.equal(final.stage, 'done');
    assert.equal(final.result?.merged, true);
    assert.equal(final.result?.alreadyMerged, false);
    assert.equal(final.result?.commitHash, crashed.newCommit);
    assert.equal(git(repoDir, 'rev-parse', 'refs/heads/main'), crashed.newCommit);
    assert.equal(readFileSync(path.join(repoDir, 'branch.txt'), 'utf8'), 'from-branch\n');
    assert.equal(readFileSync(path.join(repoDir, 'user.txt'), 'utf8'), 'user-local\n');
    assert.equal(readFileSync(path.join(repoDir, 'staged.txt'), 'utf8'), 'staged-local\n');
    assert.equal(readFileSync(path.join(repoDir, 'untracked.txt'), 'utf8'), 'untracked-local\n');
    assert.equal(git(repoDir, 'diff', '--cached', '--name-only'), 'staged.txt');
    assert.equal(git(repoDir, 'diff', '--name-only'), 'user.txt');
    assert.equal(git(repoDir, 'stash', 'list'), '');
    assert.equal(await jobs.readLock(repoDir), null);
  } finally {
    delete process.env.DEV_BRAIN_MERGE_TEST_CRASH_AT;
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('прерванный до update-ref worker: восстановление откатывает следы и возвращает stash', async () => {
  const { baseDir, repoDir, dataDir } = createRepo();
  try {
    write(repoDir, 'base.txt', 'base\n');
    write(repoDir, 'user.txt', 'user-old\n');
    commitAll(repoDir, 'init');
    git(repoDir, 'checkout', '-b', 'dev-brain/crash-squashed');
    write(repoDir, 'branch.txt', 'from-branch\n');
    commitAll(repoDir, 'branch work');
    const branchTip = git(repoDir, 'rev-parse', 'refs/heads/dev-brain/crash-squashed');
    git(repoDir, 'checkout', 'main');
    const expectedHead = git(repoDir, 'rev-parse', 'HEAD');
    write(repoDir, 'user.txt', 'user-local\n');
    write(repoDir, 'untracked.txt', 'untracked-local\n');

    const jobs = createJobs(dataDir);
    process.env.DEV_BRAIN_MERGE_TEST_CRASH_AT = 'squashed';
    let started: WorktreeMergeJob;
    try {
      started = await jobs.startJob({
        sessionId: 's-crash-squashed',
        projectPath: repoDir,
        worktree: worktreeStub('dev-brain/crash-squashed'),
        commitMessage: 'feat(test): crash squashed (t-3)',
      });
    } finally {
      delete process.env.DEV_BRAIN_MERGE_TEST_CRASH_AT;
    }

    const crashed = await waitFor(async () => {
      const job = await jobs.readJob(repoDir, started.jobId);
      if (!job || job.stage !== 'squashed' || !job.newCommit) return null;
      if (job.workerPid && isPidAlive(job.workerPid)) return null;
      return job;
    });
    assert.equal(git(repoDir, 'rev-parse', 'refs/heads/main'), expectedHead);
    assert.equal(git(repoDir, 'rev-parse', 'refs/heads/dev-brain/crash-squashed'), branchTip);
    assert.notEqual(git(repoDir, 'stash', 'list'), '');
    assert.notEqual(crashed.newCommit, expectedHead);

    const recovered = await jobs.recoverProjectJobs(repoDir, { waitAlive: true });
    const final = recovered.find((job) => job.jobId === started.jobId);
    assert.ok(final);
    assert.equal(final.stage, 'failed');
    assert.equal(final.error?.code, 'INTERRUPTED');
    assert.equal(final.error?.recoverable, true);
    assert.equal(final.result, null);
    assert.equal(git(repoDir, 'rev-parse', 'refs/heads/main'), expectedHead);
    assert.equal(git(repoDir, 'rev-parse', 'refs/heads/dev-brain/crash-squashed'), branchTip);
    assert.ok(git(repoDir, 'branch', '--list', 'dev-brain/crash-squashed'));
    assert.equal(readFileSync(path.join(repoDir, 'user.txt'), 'utf8'), 'user-local\n');
    assert.equal(readFileSync(path.join(repoDir, 'untracked.txt'), 'utf8'), 'untracked-local\n');
    assert.equal(git(repoDir, 'stash', 'list'), '');
    assert.equal(existsSync(path.join(repoDir, 'branch.txt')), false);
    assert.equal(existsSync(path.join(repoDir, '.git', 'SQUASH_MSG')), false);
    assert.equal(await jobs.readLock(repoDir), null);
  } finally {
    delete process.env.DEV_BRAIN_MERGE_TEST_CRASH_AT;
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('mutex/single-flight: второй запуск во время активного job получает MERGE_IN_PROGRESS с jobId', async () => {
  const { baseDir, repoDir, dataDir } = createRepo();
  try {
    write(repoDir, 'base.txt', 'base\n');
    commitAll(repoDir, 'init');
    git(repoDir, 'checkout', '-b', 'dev-brain/lock-branch');
    write(repoDir, 'branch.txt', 'from-branch\n');
    commitAll(repoDir, 'branch work');
    git(repoDir, 'checkout', 'main');

    const jobs = createJobs(dataDir);
    process.env.DEV_BRAIN_MERGE_TEST_DELAY_MS = '1500';
    let first: WorktreeMergeJob;
    try {
      first = await jobs.startJob({
        sessionId: 's-lock-1',
        projectPath: repoDir,
        worktree: worktreeStub('dev-brain/lock-branch'),
        commitMessage: 'feat(test): lock first (t-4)',
      });
    } finally {
      delete process.env.DEV_BRAIN_MERGE_TEST_DELAY_MS;
    }

    await assert.rejects(
      jobs.startJob({
        sessionId: 's-lock-2',
        projectPath: repoDir,
        worktree: worktreeStub('dev-brain/lock-branch'),
        commitMessage: 'feat(test): lock second (t-4)',
      }),
      (error: any) => {
        assert.equal(error?.code, 'MERGE_IN_PROGRESS');
        assert.equal(error?.jobId, first.jobId);
        assert.equal(error?.details?.sessionId, 's-lock-1');
        assert.equal(error?.details?.jobId, first.jobId);
        return true;
      },
    );

    // Тот же sessionId тоже получает 409 на уровне job-менеджера — сервис
    // присоединяется к существующему job'у по details.jobId/sessionId.
    await assert.rejects(
      jobs.startJob({
        sessionId: 's-lock-1',
        projectPath: repoDir,
        worktree: worktreeStub('dev-brain/lock-branch'),
        commitMessage: 'feat(test): lock duplicate (t-4)',
      }),
      (error: any) => {
        assert.equal(error?.code, 'MERGE_IN_PROGRESS');
        assert.equal(error?.details?.sessionId, 's-lock-1');
        assert.equal(error?.details?.jobId, first.jobId);
        return true;
      },
    );

    const active = await jobs.getActiveJob(repoDir);
    assert.equal(active?.jobId, first.jobId);

    const finished = await jobs.waitForJob(repoDir, first.jobId);
    assert.equal(finished.stage, 'done');
    assert.equal(finished.result?.merged, true);

    // После завершения первого job блокировка освобождена и следующий запуск идёт.
    const second = await jobs.startJob({
      sessionId: 's-lock-2',
      projectPath: repoDir,
      worktree: worktreeStub('dev-brain/lock-branch'),
      commitMessage: 'feat(test): lock second after (t-4)',
    });
    const secondFinished = await jobs.waitForJob(repoDir, second.jobId);
    assert.equal(secondFinished.stage, 'done');
    assert.equal(secondFinished.result?.alreadyMerged, true);
  } finally {
    delete process.env.DEV_BRAIN_MERGE_TEST_DELAY_MS;
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('worker merge: пересечение правок пользователя даёт BOARD_DIRTY_CONFLICT без изменений', async () => {
  const { baseDir, repoDir, dataDir } = createRepo();
  try {
    write(repoDir, 'shared.txt', 'base\n');
    write(repoDir, 'user.txt', 'user-old\n');
    commitAll(repoDir, 'init');
    git(repoDir, 'checkout', '-b', 'dev-brain/overlap-worker');
    write(repoDir, 'shared.txt', 'from-branch\n');
    commitAll(repoDir, 'branch work');
    git(repoDir, 'checkout', 'main');
    const beforeHead = git(repoDir, 'rev-parse', 'HEAD');

    write(repoDir, 'shared.txt', 'user-local\n');
    write(repoDir, 'user.txt', 'user-other\n');

    const jobs = createJobs(dataDir);
    const started = await jobs.startJob({
      sessionId: 's-overlap',
      projectPath: repoDir,
      worktree: worktreeStub('dev-brain/overlap-worker'),
      commitMessage: 'feat(test): overlap (t-5)',
    });
    const finished = await jobs.waitForJob(repoDir, started.jobId);
    assert.equal(finished.stage, 'failed');
    assert.equal(finished.error?.code, 'BOARD_DIRTY_CONFLICT');
    assert.equal(finished.result, null);
    assert.ok(Array.isArray((finished.error?.details as any)?.paths));
    assert.ok(((finished.error?.details as any).paths as string[]).includes('shared.txt'));
    assert.equal(git(repoDir, 'rev-parse', 'HEAD'), beforeHead);
    assert.equal(git(repoDir, 'stash', 'list'), '');
    assert.ok(git(repoDir, 'branch', '--list', 'dev-brain/overlap-worker'));
    assert.equal(readFileSync(path.join(repoDir, 'shared.txt'), 'utf8'), 'user-local\n');
    assert.equal(readFileSync(path.join(repoDir, 'user.txt'), 'utf8'), 'user-other\n');
    assert.equal(git(repoDir, 'status', '--porcelain'), 'M shared.txt\n M user.txt');
    assert.equal(await jobs.readLock(repoDir), null);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('worker merge: авто-коммит worktree и alreadyMerged-идемпотентность', async () => {
  const { baseDir, repoDir, dataDir } = createRepo();
  try {
    write(repoDir, 'base.txt', 'base\n');
    write(repoDir, 'user.txt', 'user-old\n');
    commitAll(repoDir, 'init');
    const wtPath = path.join(baseDir, 'wt-auto');
    git(repoDir, 'worktree', 'add', '-b', 'dev-brain/auto-commit', wtPath, 'main');
    write(wtPath, 'auto-new.txt', 'auto\n');
    write(wtPath, 'base.txt', 'base-from-wt\n');

    const jobs = createJobs(dataDir);
    const started = await jobs.startJob({
      sessionId: 's-auto',
      projectPath: repoDir,
      worktree: worktreeStub('dev-brain/auto-commit', 'main', wtPath),
      commitMessage: 'feat(test): auto commit (t-6)',
    });
    const finished = await jobs.waitForJob(repoDir, started.jobId);
    assert.equal(finished.stage, 'done');
    assert.equal(finished.result?.merged, true);
    assert.equal(finished.result?.committedChanges, true);
    assert.equal(finished.result?.alreadyMerged, false);
    assert.equal(readFileSync(path.join(repoDir, 'auto-new.txt'), 'utf8'), 'auto\n');
    assert.equal(readFileSync(path.join(repoDir, 'base.txt'), 'utf8'), 'base-from-wt\n');
    assert.equal(git(repoDir, 'log', '-1', '--format=%s'), 'feat(test): auto commit (t-6)');
    assert.equal(git(wtPath, 'log', '-1', '--format=%s'), 'feat(test): auto commit (t-6)');

    // Ветка без коммитов сверх основной — идемпотентный alreadyMerged без изменений.
    git(repoDir, 'branch', 'dev-brain/noop');
    write(repoDir, 'user.txt', 'user-local\n');
    write(repoDir, 'untracked.txt', 'untracked-local\n');
    const beforeHead = git(repoDir, 'rev-parse', 'HEAD');
    const noopStarted = await jobs.startJob({
      sessionId: 's-noop',
      projectPath: repoDir,
      worktree: worktreeStub('dev-brain/noop'),
      commitMessage: 'feat(test): noop (t-6)',
    });
    const noopFinished = await jobs.waitForJob(repoDir, noopStarted.jobId);
    assert.equal(noopFinished.stage, 'done');
    assert.equal(noopFinished.result?.alreadyMerged, true);
    assert.equal(noopFinished.result?.committedChanges, false);
    assert.equal(git(repoDir, 'rev-parse', 'HEAD'), beforeHead);
    assert.equal(readFileSync(path.join(repoDir, 'user.txt'), 'utf8'), 'user-local\n');
    assert.equal(readFileSync(path.join(repoDir, 'untracked.txt'), 'utf8'), 'untracked-local\n');
    assert.equal(git(repoDir, 'stash', 'list'), '');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('legacy-мерж: DATA_DIR внутри репозитория не попадает в git stash и не ломает возврат правок', async () => {
  const { baseDir, repoDir } = createRepo();
  try {
    const dataDir = path.join(repoDir, 'data');
    write(repoDir, 'base.txt', 'base\n');
    write(repoDir, 'user.txt', 'user-old\n');
    write(repoDir, 'staged.txt', 'staged-old\n');
    commitAll(repoDir, 'init');

    git(repoDir, 'checkout', '-b', 'dev-brain/data-inside-repo');
    write(repoDir, 'base.txt', 'from-branch\n');
    write(repoDir, 'branch-new.txt', 'new\n');
    commitAll(repoDir, 'branch work');
    git(repoDir, 'checkout', 'main');

    write(repoDir, 'user.txt', 'user-local\n');
    write(repoDir, 'staged.txt', 'staged-local\n');
    git(repoDir, 'add', 'staged.txt');
    write(repoDir, 'notes/untracked.txt', 'untracked-local\n');

    // DATA_DIR намеренно лежит внутри вмерживаемого репозитория и не в .gitignore.
    const jobs = createJobs(dataDir);
    const started = await jobs.startJob({
      sessionId: 's-data-inside',
      projectPath: repoDir,
      worktree: worktreeStub('dev-brain/data-inside-repo'),
      commitMessage: 'feat(test): data inside repo (t-8)',
    });

    const finished = await jobs.waitForJob(repoDir, started.jobId);
    assert.equal(finished.stage, 'done');
    assert.equal(finished.error, null);
    assert.equal(finished.result?.merged, true);
    assert.ok(finished.result?.commitHash);

    // Правки пользователя возвращены из stash, сам stash пуст (job-файл не уехал в него).
    assert.equal(readFileSync(path.join(repoDir, 'user.txt'), 'utf8'), 'user-local\n');
    assert.equal(readFileSync(path.join(repoDir, 'staged.txt'), 'utf8'), 'staged-local\n');
    assert.equal(readFileSync(path.join(repoDir, 'notes/untracked.txt'), 'utf8'), 'untracked-local\n');
    assert.equal(git(repoDir, 'stash', 'list'), '');
    assert.equal(readFileSync(path.join(repoDir, 'base.txt'), 'utf8'), 'from-branch\n');
    assert.equal(readFileSync(path.join(repoDir, 'branch-new.txt'), 'utf8'), 'new\n');

    // Файлы состояния приложения остались на месте и исключены из git status.
    assert.equal(existsSync(jobs.jobPath(repoDir, started.jobId)), true);
    const status = git(repoDir, 'status', '--porcelain');
    assert.equal(status.includes('data/'), false);
    assert.equal(status.includes('merge-jobs'), false);
    assert.equal(await jobs.readLock(repoDir), null);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('waitForJob переживает кратковременную пропажу job-файла активного job\'а', async () => {
  const { baseDir, repoDir, dataDir } = createRepo();
  try {
    write(repoDir, 'base.txt', 'base\n');
    commitAll(repoDir, 'init');
    git(repoDir, 'checkout', '-b', 'dev-brain/missing-job-file');
    write(repoDir, 'branch.txt', 'from-branch\n');
    commitAll(repoDir, 'branch work');
    git(repoDir, 'checkout', 'main');

    const jobs = createJobs(dataDir);
    process.env.DEV_BRAIN_MERGE_TEST_DELAY_MS = '1500';
    let started: WorktreeMergeJob;
    try {
      started = await jobs.startJob({
        sessionId: 's-missing-file',
        projectPath: repoDir,
        worktree: worktreeStub('dev-brain/missing-job-file'),
        commitMessage: 'feat(test): missing file (t-9)',
      });
    } finally {
      delete process.env.DEV_BRAIN_MERGE_TEST_DELAY_MS;
    }

    // Дожидаемся, пока worker запишет свой PID, затем имитируем окно отсутствия job-файла.
    await waitFor(async () => {
      const job = await jobs.readJob(repoDir, started.jobId);
      return job?.workerPid ? job : null;
    });
    const jobFile = jobs.jobPath(repoDir, started.jobId);
    const savedJob = readFileSync(jobFile, 'utf8');
    rmSync(jobFile, { force: true });

    setTimeout(() => {
      writeFileSync(jobFile, savedJob, 'utf8');
    }, 300);

    const finished = await jobs.waitForJob(repoDir, started.jobId);
    assert.equal(finished.stage, 'done');
    assert.equal(finished.result?.merged, true);
    assert.equal(await jobs.readLock(repoDir), null);

    // Реально отсутствующий job по-прежнему даёт NOT_FOUND.
    await assert.rejects(
      jobs.waitForJob(repoDir, 'job-1000000000000-deadbeef'),
      (error: any) => {
        assert.equal(error?.code, 'NOT_FOUND');
        return true;
      },
    );
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('SessionsService: структурированные ошибки ACTIVE_RUN/NOT_FOUND и статус merge-status', async () => {
  const { baseDir, repoDir, dataDir } = createRepo();
  try {
    write(repoDir, 'base.txt', 'base\n');
    commitAll(repoDir, 'init');

    const makeService = (session: any, activeRun: any = null) => {
      const sessionsRepo = {
        findOne: async () => session,
        update: async () => undefined,
        save: async (value: any) => value,
        find: async () => [session],
      };
      const runsRepo = { findOne: async () => activeRun };
      const projectsRepo = {
        findOne: async () => ({ id: session.projectId, name: 'repo', path: repoDir }),
        find: async () => [{ id: session.projectId, name: 'repo', path: repoDir }],
      };
      const jobs = createJobs(dataDir);
      const worktrees = { cleanup: async () => undefined, inspect: async () => ({}) };
      const service = new SessionsService(
        sessionsRepo as any,
        {} as any,
        runsRepo as any,
        projectsRepo as any,
        {} as any,
        {} as any,
        worktrees as any,
        jobs as any,
        { getEffective: async () => ({}) } as any,
        { list: async () => ({ tasks: [] }) } as any,
      );
      return { service, jobs };
    };

    const worktree = worktreeStub('dev-brain/status-branch');
    const baseSession = {
      id: 's-status',
      ownerId: 'u1',
      projectId: 'p1',
      project: { id: 'p1', name: 'repo', path: repoDir },
      title: 'status',
      origin: null,
      worktree,
    };

    // Нет worktree -> 400 NOT_FOUND.
    const noWorktree = makeService({ ...baseSession, worktree: null }).service;
    await assert.rejects(noWorktree.mergeWorktree('u1', 's-status'), (error: any) => {
      assert.equal(error?.getStatus?.(), 400);
      assert.equal(error?.getResponse?.().code, 'NOT_FOUND');
      assert.equal(error?.getResponse?.().recoverable, true);
      return true;
    });

    // Активный прогон -> 400 ACTIVE_RUN.
    const activeRun = makeService(baseSession, { id: 'run-1' }).service;
    await assert.rejects(activeRun.mergeWorktree('u1', 's-status'), (error: any) => {
      assert.equal(error?.getStatus?.(), 400);
      const body = error?.getResponse?.();
      assert.equal(body.code, 'ACTIVE_RUN');
      assert.equal(body.recoverable, true);
      assert.match(body.message, /Сессия ещё выполняется/);
      return true;
    });

    // Статус без job'ов -> idle.
    const { service, jobs } = makeService(baseSession);
    const idle = await service.mergeStatus('u1', 's-status');
    assert.equal(idle.status, 'idle');
    assert.equal(idle.jobId, null);
    assert.equal(idle.active, false);
    assert.equal(idle.branch, 'dev-brain/status-branch');

    // Статус последнего job'а (failed BOARD_DIRTY_CONFLICT).
    git(repoDir, 'checkout', '-b', 'dev-brain/status-branch');
    write(repoDir, 'shared.txt', 'branch\n');
    commitAll(repoDir, 'branch work');
    git(repoDir, 'checkout', 'main');
    write(repoDir, 'shared.txt', 'user\n');
    const started = await jobs.startJob({
      sessionId: 's-status',
      projectPath: repoDir,
      worktree,
      commitMessage: 'feat(test): status (t-7)',
    });
    await jobs.waitForJob(repoDir, started.jobId);
    const failedStatus = await service.mergeStatus('u1', 's-status');
    assert.equal(failedStatus.jobId, started.jobId);
    assert.equal(failedStatus.status, 'failed');
    assert.equal(failedStatus.stage, 'failed');
    assert.equal(failedStatus.error?.code, 'BOARD_DIRTY_CONFLICT');
    assert.equal(failedStatus.recoverable, true);
    assert.equal(failedStatus.active, false);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});
