import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { HarnessPresetsService } from '../src/harness/harness-presets.service';
import { ConflictStore, saveConflictFile } from '../src/worktrees/worktree-conflict';
import { executeConflictCompletion, executeMergeJob } from '../src/worktrees/worktree-merge.engine';
import {
  buildWorktreeMergePreview,
  getWorktreeMergePreviewFileDetails,
} from '../src/worktrees/worktree-preview';
import {
  getWorktreeDiffSummary,
  getWorktreeFileDiff,
  getWorktreeFileDiffContents,
} from '../src/worktrees/worktree-diff';
import { WorktreesService } from '../src/worktrees/worktrees.service';
import type {
  SessionWorktree,
  WorktreeMergeJob,
} from '../src/worktrees/worktree.types';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function createRepo(): { baseDir: string; repoDir: string; dataDir: string } {
  const baseDir = mkdtempSync(path.join(os.tmpdir(), 'dev-brain-snapshot-'));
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

function createService(baseDir: string): WorktreesService {
  return new WorktreesService({
    getDataDir: () => baseDir,
  } as unknown as HarnessPresetsService);
}

function makeJob(
  worktree: SessionWorktree,
  repoDir: string,
  sessionId: string,
  commitMessage: string,
  extra: Partial<WorktreeMergeJob> = {},
): WorktreeMergeJob {
  const now = new Date().toISOString();
  return {
    jobId: `job-${Math.random().toString(36).slice(2, 10)}`,
    sessionId,
    projectPath: repoDir,
    branch: worktree.branch,
    baseBranch: worktree.baseBranch ?? 'main',
    commitMessage,
    worktreePath: worktree.path,
    expectedHead: null,
    newCommit: null,
    stashRef: null,
    stashMessage: null,
    committedChanges: false,
    fallback: null,
    baseSnapshot: worktree.baseSnapshot ?? null,
    stage: 'prepared',
    createdAt: now,
    updatedAt: now,
    workerPid: null,
    steps: [],
    result: null,
    error: null,
    mode: 'merge',
    conflictId: null,
    ...extra,
  };
}

const noopUpdate = async (_state: WorktreeMergeJob) => undefined;

test('снимок рабочей копии в worktree: все правки переносятся, основная папка не меняется', async () => {
  const { baseDir, repoDir } = createRepo();
  try {
    write(repoDir, '.gitignore', '.env\n');
    write(repoDir, 'user.txt', 'user-old\n');
    write(repoDir, 'staged.txt', 'staged-old\n');
    write(repoDir, 'shared.txt', 'line1\nline2\nline3\n');
    write(repoDir, 'base.txt', 'base\n');
    commitAll(repoDir, 'init');
    write(repoDir, '.env', 'secret\n');
    const beforeHead = git(repoDir, 'rev-parse', 'HEAD');

    // Незакоммиченные/проиндексированные/неотслеживаемые правки пользователя.
    write(repoDir, 'user.txt', 'user-local\n');
    write(repoDir, 'staged.txt', 'staged-local\n');
    git(repoDir, 'add', 'staged.txt');
    write(repoDir, 'notes/user-new.txt', 'user-new\n');

    const service = createService(baseDir);
    const worktree = await service.createForSession({
      sessionId: 's-snap',
      projectId: 'p1',
      projectPath: repoDir,
      taskId: null,
      sessionTitle: 'Снимок',
      projectName: 'repo',
    });

    assert.ok(worktree.baseSnapshot);
    assert.equal(worktree.baseCommit, beforeHead);
    assert.equal(worktree.baseBranch, 'main');
    // Ветка стартует от снимка S, S закреплён служебной ссылкой.
    assert.equal(git(repoDir, 'rev-parse', `refs/heads/${worktree.branch}`), worktree.baseSnapshot);
    assert.equal(
      git(repoDir, 'rev-parse', 'refs/dev-brain/snapshots/s-snap'),
      worktree.baseSnapshot,
    );
    // В worktree есть все нехранёные в коммите файлы (кроме ignored).
    assert.ok(worktree.path && existsSync(worktree.path));
    assert.equal(readFileSync(path.join(worktree.path!, 'user.txt'), 'utf8'), 'user-local\n');
    assert.equal(readFileSync(path.join(worktree.path!, 'staged.txt'), 'utf8'), 'staged-local\n');
    assert.equal(
      readFileSync(path.join(worktree.path!, 'notes/user-new.txt'), 'utf8'),
      'user-new\n',
    );
    assert.equal(existsSync(path.join(worktree.path!, '.env')), false);

    // Основная ветка, индекс и рабочая копия пользователя не изменились.
    assert.equal(git(repoDir, 'rev-parse', 'HEAD'), beforeHead);
    assert.equal(readFileSync(path.join(repoDir, 'user.txt'), 'utf8'), 'user-local\n');
    assert.equal(git(repoDir, 'diff', '--cached', '--name-only'), 'staged.txt');
    assert.equal(git(repoDir, 'diff', '--name-only'), 'user.txt');
    assert.equal(git(repoDir, 'status', '--porcelain', 'notes/user-new.txt'), '?? notes/user-new.txt');

    // Ветка на снимке без коммитов агента — не «вмержена» и не потеряна.
    const inspection = await service.inspect(worktree, repoDir);
    assert.equal(inspection.branchExists, true);
    assert.equal(inspection.mergedIntoBase, false);

    // Cleanup снимает служебную ссылку снимка.
    await service.cleanup(repoDir, worktree, 's-snap');
    let snapshotRefExists = true;
    try {
      git(repoDir, 'rev-parse', '--verify', '--quiet', 'refs/dev-brain/snapshots/s-snap');
    } catch {
      snapshotRefExists = false;
    }
    assert.equal(snapshotRefExists, false);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('clean-старт не создаёт снимок (baseSnapshot: null)', async () => {
  const { baseDir, repoDir } = createRepo();
  try {
    write(repoDir, 'a.txt', 'a\n');
    commitAll(repoDir, 'init');
    const service = createService(baseDir);
    const worktree = await service.createForSession({
      sessionId: 's-clean',
      projectId: 'p1',
      projectPath: repoDir,
      taskId: null,
      sessionTitle: 'Чистый',
      projectName: 'repo',
    });
    assert.equal(worktree.baseSnapshot, null);
    assert.equal(git(repoDir, 'rev-parse', `refs/heads/${worktree.branch}`), worktree.baseCommit);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('мерж применяет только дельту ветки от снимка поверх актуального HEAD и сохраняет правки пользователя', async () => {
  const { baseDir, repoDir, dataDir } = createRepo();
  try {
    write(repoDir, '.gitignore', '.env\n');
    write(repoDir, 'user.txt', 'user-old\n');
    write(repoDir, 'staged.txt', 'staged-old\n');
    write(repoDir, 'shared.txt', 'line1\nline2\nline3\n');
    commitAll(repoDir, 'init');
    write(repoDir, '.env', 'secret\n');

    write(repoDir, 'user.txt', 'user-local\n');
    write(repoDir, 'staged.txt', 'staged-local\n');
    git(repoDir, 'add', 'staged.txt');
    write(repoDir, 'notes/user-new.txt', 'user-new\n');

    const service = createService(baseDir);
    const worktree = await service.createForSession({
      sessionId: 's-merge',
      projectId: 'p1',
      projectPath: repoDir,
      taskId: null,
      sessionTitle: 'Merge',
      projectName: 'repo',
    });

    // Агент работает в worktree: меняет другую строку того же файла и добавляет файл.
    write(worktree.path!, 'shared.txt', 'line1\nline2-agent\nline3\n');
    write(worktree.path!, 'agent.txt', 'agent\n');

    // Diff активной ветки показывает только изменения агента от снимка.
    const activeDiff = await getWorktreeDiffSummary(repoDir, worktree);
    assert.equal(activeDiff.available, true);
    assert.deepEqual(
      activeDiff.files.map((file) => file.path).sort(),
      ['agent.txt', 'shared.txt'],
    );
    const agentDiff = await getWorktreeFileDiff(repoDir, worktree, 'agent.txt');
    assert.equal(agentDiff.status, 'added');
    assert.ok(agentDiff.additions > 0);
    const contents = await getWorktreeFileDiffContents(repoDir, worktree, 'agent.txt');
    assert.equal(contents.oldContent, '');
    assert.equal(contents.newContent, 'agent\n');

    // Предпросмотр мержа (dry-run) не меняет основную папку и ветки.
    const headBeforePreview = git(repoDir, 'rev-parse', 'HEAD');
    const statusBeforePreview = git(repoDir, 'status', '--porcelain=v1', '--untracked-files=all');
    const preview = await buildWorktreeMergePreview({
      projectPath: repoDir,
      projectId: 'p1',
      sessionId: 's-merge',
      worktree,
      commitMessage: 'feat(test): агент (t-1)',
    });
    assert.equal(preview.hasConflicts, false);
    assert.deepEqual(preview.conflicts, []);
    assert.equal(preview.hasChanges, true);
    assert.deepEqual(
      preview.squashFiles.map((file) => file.path).sort(),
      ['agent.txt', 'shared.txt'],
    );
    assert.equal(preview.commitMessage, 'feat(test): агент (t-1)');
    assert.ok(preview.recentCommits.length >= 1);
    assert.equal(preview.recentCommits[0].subject, 'init');
    assert.equal(git(repoDir, 'rev-parse', 'HEAD'), headBeforePreview);
    assert.equal(
      git(repoDir, 'status', '--porcelain=v1', '--untracked-files=all'),
      statusBeforePreview,
    );
    assert.equal(git(repoDir, 'rev-parse', `refs/heads/${worktree.branch}`), worktree.baseSnapshot);

    // В основной ветке появляется независимый коммит во время работы агента.
    write(repoDir, 'main-only.txt', 'main\n');
    git(repoDir, 'add', 'main-only.txt');
    // --only: коммитим только main-only.txt, не захватывая проиндексированный staged.txt.
    git(repoDir, 'commit', '-m', 'main moved', '--only', '--', 'main-only.txt');
    const headBeforeMerge = git(repoDir, 'rev-parse', 'HEAD');

    const job = makeJob(worktree, repoDir, 's-merge', 'feat(test): агент (t-1)');
    const finished = await executeMergeJob(job, noopUpdate, { log: false });
    assert.equal(finished.error, null, JSON.stringify(finished.error));
    assert.equal(finished.stage, 'done');
    assert.equal(finished.result?.merged, true);
    assert.equal(finished.result?.alreadyMerged, false);
    assert.ok(finished.result?.commitHash);
    const squashCommit = finished.result!.commitHash!;

    // Squash-коммит создан поверх актуального HEAD и содержит только дельту агента.
    assert.equal(git(repoDir, 'rev-parse', 'HEAD'), squashCommit);
    assert.equal(git(repoDir, 'rev-parse', 'HEAD~1'), headBeforeMerge);
    assert.equal(git(repoDir, 'log', '-1', '--format=%s'), 'feat(test): агент (t-1)');
    assert.deepEqual(
      git(repoDir, 'diff', '--name-only', 'HEAD~1', 'HEAD').split(/\r?\n/).filter(Boolean).sort(),
      ['agent.txt', 'shared.txt'],
    );
    assert.equal(readFileSync(path.join(repoDir, 'agent.txt'), 'utf8'), 'agent\n');
    assert.equal(
      readFileSync(path.join(repoDir, 'shared.txt'), 'utf8'),
      'line1\nline2-agent\nline3\n',
    );
    assert.equal(readFileSync(path.join(repoDir, 'main-only.txt'), 'utf8'), 'main\n');

    // Правки пользователя остались незакоммиченными поверх коммита.
    assert.equal(readFileSync(path.join(repoDir, 'user.txt'), 'utf8'), 'user-local\n');
    assert.equal(readFileSync(path.join(repoDir, 'staged.txt'), 'utf8'), 'staged-local\n');
    assert.equal(
      readFileSync(path.join(repoDir, 'notes/user-new.txt'), 'utf8'),
      'user-new\n',
    );
    assert.equal(existsSync(path.join(repoDir, '.env')), true);
    const status = execFileSync(
      'git',
      ['status', '--porcelain=v1', '--untracked-files=all'],
      { cwd: repoDir, encoding: 'utf8' },
    );
    assert.match(status, /^ M user\.txt$/m);
    assert.match(status, /^ M staged\.txt$/m);
    assert.match(status, /^\?\? notes\/user-new\.txt$/m);
    assert.doesNotMatch(status, /agent\.txt|shared\.txt|main-only\.txt/);
    assert.equal(git(repoDir, 'stash', 'list'), '');

    // Служебная ссылка снимка снята после мержа.
    const refExists = (() => {
      try {
        git(repoDir, 'rev-parse', '--verify', '--quiet', 'refs/dev-brain/snapshots/s-merge');
        return true;
      } catch {
        return false;
      }
    })();
    assert.equal(refExists, false);

    // Diff после мержа строится по squash-коммиту.
    const mergedWorktree: SessionWorktree = {
      ...worktree,
      path: null,
      mergedAt: new Date().toISOString(),
      mergedCommit: squashCommit,
    };
    const mergedDiff = await getWorktreeDiffSummary(repoDir, mergedWorktree);
    assert.equal(mergedDiff.available, true);
    assert.equal(mergedDiff.merged, true);
    assert.deepEqual(
      mergedDiff.files.map((file) => file.path).sort(),
      ['agent.txt', 'shared.txt'],
    );
    void dataDir;
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('конфликт ветки с основной веткой строится от базы S и разрешается complete', async () => {
  const { baseDir, repoDir, dataDir } = createRepo();
  try {
    write(repoDir, 'shared.txt', 'line1\nbase\nline3\n');
    commitAll(repoDir, 'init');
    // Правка пользователя на старте (попадает в снимок S).
    write(repoDir, 'shared.txt', 'user1\nbase\nline3\n');

    const service = createService(baseDir);
    const worktree = await service.createForSession({
      sessionId: 's-conflict',
      projectId: 'p1',
      projectPath: repoDir,
      taskId: null,
      sessionTitle: 'Конфликт',
      projectName: 'repo',
    });
    // Агент меняет среднюю строку.
    write(worktree.path!, 'shared.txt', 'user1\nagent\nline3\n');

    // В основной ветке та же строка изменена иначе (правка пользователя вошла в коммит).
    write(repoDir, 'shared.txt', 'user1\nfrom-main\nline3\n');
    git(repoDir, 'add', 'shared.txt');
    git(repoDir, 'commit', '-m', 'main work');
    const expectedHead = git(repoDir, 'rev-parse', 'HEAD');

    const conflictsDir = path.join(dataDir, 'merge-conflicts');
    const store = new ConflictStore(conflictsDir);
    const job = makeJob(worktree, repoDir, 's-conflict', 'feat(test): конфликт (t-2)');
    const failed = await executeMergeJob(job, noopUpdate, { log: false, conflictStore: store });
    assert.equal(failed.stage, 'failed');
    assert.equal(failed.error?.code, 'CONFLICT');
    const details = failed.error?.details as { conflicts?: string[]; conflictId?: string };
    assert.deepEqual(details.conflicts, ['shared.txt']);
    assert.ok(details.conflictId);
    assert.equal(git(repoDir, 'rev-parse', 'HEAD'), expectedHead);
    assert.equal(readFileSync(path.join(repoDir, 'shared.txt'), 'utf8'), 'user1\nfrom-main\nline3\n');
    assert.equal(git(repoDir, 'stash', 'list'), '');

    const state = await store.read(repoDir, details.conflictId as string);
    assert.ok(state);
    assert.equal(state!.mergeBase, worktree.baseSnapshot);
    assert.equal(state!.kind, 'branch');
    const stored = state!.files.find((file) => file.path === 'shared.txt')!;
    // База — снимок S с правкой пользователя, ours — H, theirs — ветка.
    assert.equal(stored.base, 'user1\nbase\nline3\n');
    assert.equal(stored.ours, 'user1\nfrom-main\nline3\n');
    assert.equal(stored.theirs, 'user1\nagent\nline3\n');
    assert.ok(stored.blocks.length >= 1);

    // Предпросмотр конфликта и его файла работает без сохранения состояния.
    const preview = await buildWorktreeMergePreview({
      projectPath: repoDir,
      projectId: 'p1',
      sessionId: 's-conflict',
      worktree,
      commitMessage: 'feat(test): конфликт (t-2)',
    });
    assert.equal(preview.hasConflicts, true);
    assert.deepEqual(preview.branchConflicts, ['shared.txt']);
    const previewFile = await getWorktreeMergePreviewFileDetails(
      {
        projectPath: repoDir,
        projectId: 'p1',
        sessionId: 's-conflict',
        worktree,
        commitMessage: 'feat(test): конфликт (t-2)',
      },
      'shared.txt',
    );
    assert.ok(previewFile);
    assert.equal(previewFile!.base, 'user1\nbase\nline3\n');
    assert.equal(previewFile!.theirs, 'user1\nagent\nline3\n');

    await saveConflictFile(store, state!, {
      path: 'shared.txt',
      content: 'user1\nresolved\nline3\n',
      resolved: true,
    });

    const completeJob = makeJob(worktree, repoDir, 's-conflict', 'feat(test): конфликт (t-2)', {
      mode: 'complete',
      conflictId: details.conflictId as string,
      expectedHead: state!.expectedHead,
    });
    const completed = await executeConflictCompletion(completeJob, noopUpdate, {
      log: false,
      conflictStore: store,
    });
    assert.equal(completed.stage, 'done', JSON.stringify(completed.error));
    assert.equal(completed.result?.merged, true);
    assert.equal(readFileSync(path.join(repoDir, 'shared.txt'), 'utf8'), 'user1\nresolved\nline3\n');
    assert.equal(git(repoDir, 'log', '-1', '--format=%s'), 'feat(test): конфликт (t-2)');
    assert.equal(git(repoDir, 'stash', 'list'), '');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('конфликт с текущей рабочей копией: structured CONFLICT без изменения HEAD и рабочей копии', async () => {
  const { baseDir, repoDir, dataDir } = createRepo();
  try {
    write(repoDir, 'shared.txt', 'base\n');
    write(repoDir, 'user.txt', 'user-old\n');
    commitAll(repoDir, 'init');
    write(repoDir, 'user.txt', 'user-local\n');

    const service = createService(baseDir);
    const worktree = await service.createForSession({
      sessionId: 's-wc',
      projectId: 'p1',
      projectPath: repoDir,
      taskId: null,
      sessionTitle: 'Рабочая копия',
      projectName: 'repo',
    });
    // Агент меняет shared.txt в worktree.
    write(worktree.path!, 'shared.txt', 'agent\n');
    // Пользователь после старта тоже меняет shared.txt иначе.
    write(repoDir, 'shared.txt', 'user-late\n');
    const headBefore = git(repoDir, 'rev-parse', 'HEAD');

    const store = new ConflictStore(path.join(dataDir, 'merge-conflicts'));
    const preview = await buildWorktreeMergePreview({
      projectPath: repoDir,
      projectId: 'p1',
      sessionId: 's-wc',
      worktree,
      commitMessage: 'feat(test): wc (t-3)',
    });
    assert.equal(preview.hasConflicts, true);
    assert.deepEqual(preview.branchConflicts, []);
    assert.deepEqual(preview.workingCopyConflicts, ['shared.txt']);
    assert.deepEqual(preview.conflicts, ['shared.txt']);

    const previewFile = await getWorktreeMergePreviewFileDetails(
      {
        projectPath: repoDir,
        projectId: 'p1',
        sessionId: 's-wc',
        worktree,
        commitMessage: 'feat(test): wc (t-3)',
      },
      'shared.txt',
    );
    assert.ok(previewFile);
    assert.equal(previewFile!.ours, 'user-late\n');
    assert.equal(previewFile!.theirs, 'agent\n');

    const job = makeJob(worktree, repoDir, 's-wc', 'feat(test): wc (t-3)');
    const failed = await executeMergeJob(job, noopUpdate, { log: false, conflictStore: store });
    assert.equal(failed.stage, 'failed');
    assert.equal(failed.error?.code, 'CONFLICT');
    const details = failed.error?.details as {
      conflicts?: string[];
      conflictId?: string;
      workingCopyConflict?: boolean;
    };
    assert.deepEqual(details.conflicts, ['shared.txt']);
    assert.equal(details.workingCopyConflict, true);
    assert.ok(details.conflictId);
    // HEAD и рабочая копия не тронуты (auto-коммит worktree в ветку допустим).
    assert.equal(git(repoDir, 'rev-parse', 'HEAD'), headBefore);
    assert.equal(readFileSync(path.join(repoDir, 'shared.txt'), 'utf8'), 'user-late\n');
    assert.equal(readFileSync(path.join(repoDir, 'user.txt'), 'utf8'), 'user-local\n');
    assert.ok(git(repoDir, 'branch', '--list', worktree.branch));

    const state = await store.read(repoDir, details.conflictId as string);
    assert.ok(state);
    assert.equal(state!.kind, 'working-copy');
    const stored = state!.files.find((file) => file.path === 'shared.txt')!;
    assert.equal(stored.base, 'base\n');
    assert.equal(stored.ours, 'user-late\n');
    assert.equal(stored.theirs, 'agent\n');

    // Завершение разрешения: коммит результата слияния ветки (C) на ветке,
    // разрешённые правки рабочей копии остаются незакоммиченными поверх.
    await saveConflictFile(store, state!, {
      path: 'shared.txt',
      content: 'resolved\n',
      resolved: true,
    });
    const completeJob = makeJob(worktree, repoDir, 's-wc', 'feat(test): wc (t-3)', {
      mode: 'complete',
      conflictId: details.conflictId as string,
      expectedHead: state!.expectedHead,
    });
    const completed = await executeConflictCompletion(completeJob, noopUpdate, {
      log: false,
      conflictStore: store,
    });
    assert.equal(completed.stage, 'done', JSON.stringify(completed.error));
    assert.equal(completed.result?.merged, true);
    assert.equal(git(repoDir, 'rev-parse', 'HEAD'), completed.result?.commitHash);
    assert.equal(git(repoDir, 'show', 'HEAD:shared.txt'), 'agent');
    assert.equal(readFileSync(path.join(repoDir, 'shared.txt'), 'utf8'), 'resolved\n');
    assert.equal(readFileSync(path.join(repoDir, 'user.txt'), 'utf8'), 'user-local\n');
    assert.equal(git(repoDir, 'diff', '--name-only').split(/\r?\n/).sort().join(','), 'shared.txt,user.txt');
    assert.equal(git(repoDir, 'stash', 'list'), '');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('разные строки одного файла и одинаковые правки не дают ложных конфликтов', async () => {
  const { baseDir, repoDir } = createRepo();
  try {
    write(repoDir, 'shared.txt', 'line1\nline2\nline3\nline4\n');
    write(repoDir, 'same.txt', 'value\n');
    write(repoDir, '.task-manager/t-1.md', 'title\nstatus\nbody\n');
    commitAll(repoDir, 'init');
    // Правки пользователя на старте: другая строка shared.txt, same.txt и строки задачи.
    write(repoDir, 'shared.txt', 'line1-user\nline2\nline3\nline4\n');
    write(repoDir, 'same.txt', 'same-value\n');
    write(repoDir, '.task-manager/t-1.md', 'title-user\nstatus\nbody\n');

    const service = createService(baseDir);
    const worktree = await service.createForSession({
      sessionId: 's-clean-merge',
      projectId: 'p1',
      projectPath: repoDir,
      taskId: 't-1',
      taskTitle: 'Задача',
      taskType: 'feat',
      taskScope: 'worktree',
      sessionTitle: 'Сессия',
      projectName: 'repo',
    });
    // Агент меняет другую строку shared.txt и файл задачи; same.txt оставляет
    // с той же правкой, что уже была у пользователя на старте (ложный конфликт
    // «одинаковые правки» должен исчезнуть).
    write(worktree.path!, 'shared.txt', 'line1-user\nline2\nline3\nline4-agent\n');
    write(worktree.path!, '.task-manager/t-1.md', 'title-user\nstatus\nbody-agent\n');

    const preview = await buildWorktreeMergePreview({
      projectPath: repoDir,
      projectId: 'p1',
      sessionId: 's-clean-merge',
      worktree,
      commitMessage: 'feat(worktree): задача (t-1)',
    });
    assert.equal(preview.hasConflicts, false);

    const job = makeJob(worktree, repoDir, 's-clean-merge', 'feat(worktree): задача (t-1)');
    const finished = await executeMergeJob(job, noopUpdate, { log: false });
    assert.equal(finished.stage, 'done', JSON.stringify(finished.error));
    assert.equal(finished.result?.merged, true);
    // В коммит попала только дельта агента (файл задачи и строки, тронутые агентом).
    assert.equal(readFileSync(path.join(repoDir, 'shared.txt'), 'utf8'), 'line1-user\nline2\nline3\nline4-agent\n');
    assert.equal(readFileSync(path.join(repoDir, 'same.txt'), 'utf8'), 'same-value\n');
    assert.equal(
      readFileSync(path.join(repoDir, '.task-manager', 't-1.md'), 'utf8'),
      'title-user\nstatus\nbody-agent\n',
    );
    // Стартовые правки пользователя остались незакоммиченными, в коммите только дельта агента.
    assert.equal(git(repoDir, 'show', 'HEAD:shared.txt'), 'line1\nline2\nline3\nline4-agent');
    assert.equal(git(repoDir, 'show', 'HEAD:same.txt'), 'value');
    assert.equal(
      git(repoDir, 'show', 'HEAD:.task-manager/t-1.md'),
      'title\nstatus\nbody-agent',
    );
    const status = execFileSync('git', ['status', '--porcelain=v1'], { cwd: repoDir, encoding: 'utf8' });
    assert.match(status, /^ M shared\.txt$/m);
    assert.match(status, /^ M same\.txt$/m);
    assert.match(status, /^ M \.task-manager\/t-1\.md$/m);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('removeSnapshotRef: cleanup старых записей без снимка не падает', async () => {
  const { baseDir, repoDir } = createRepo();
  try {
    write(repoDir, 'a.txt', 'a\n');
    commitAll(repoDir, 'init');
    const service = createService(baseDir);
    const worktree: SessionWorktree = {
      branch: 'dev-brain/old',
      path: null,
      baseBranch: 'main',
      baseCommit: null,
      baseSnapshot: null,
      taskId: null,
      createdAt: new Date().toISOString(),
      mergedAt: null,
      missingAt: null,
    };
    await service.cleanup(repoDir, worktree, 's-old');
    assert.equal(existsSync(path.join(repoDir, '.git')), true);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});


