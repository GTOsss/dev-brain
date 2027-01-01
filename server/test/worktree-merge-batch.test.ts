import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { HarnessPresetsService } from '../src/harness/harness-presets.service';
import { WorktreeMergeJobsService } from '../src/worktrees/worktree-merge-jobs.service';
import { WorktreesService } from '../src/worktrees/worktrees.service';
import type { SessionWorktree } from '../src/worktrees/worktree.types';
import { SessionsService } from '../src/sessions/sessions.service';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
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

class MemoryRepo<T extends Record<string, any>> {
  constructor(public items: T[]) {}

  private matches(item: T, where?: Record<string, any>): boolean {
    if (!where) return true;
    return Object.entries(where).every(([key, value]) => item[key] === value);
  }

  async find(options?: { where?: Record<string, any> }): Promise<T[]> {
    return this.items.filter((item) => this.matches(item, options?.where)).map((item) => item);
  }

  async findOne(options?: { where?: Record<string, any> }): Promise<T | null> {
    return this.items.find((item) => this.matches(item, options?.where)) ?? null;
  }

  async update(criteria: Record<string, any>, patch: Record<string, any>): Promise<void> {
    for (const item of this.items) {
      if (this.matches(item, criteria)) Object.assign(item, patch);
    }
  }

  async save(entity: T): Promise<T> {
    const index = this.items.findIndex((item) => item.id === entity.id);
    if (index >= 0) this.items[index] = entity;
    else this.items.push(entity);
    return entity;
  }
}

function worktreeStub(branch: string, createdAt: string): SessionWorktree {
  return {
    branch,
    path: null,
    baseBranch: 'main',
    baseCommit: null,
    baseSnapshot: null,
    mergedCommit: null,
    taskId: null,
    createdAt,
    mergedAt: null,
    missingAt: null,
  };
}

test('batch-мерж: конфликт блокирует batch, bulk-сохранение и complete автопродолжают его', async () => {
  const baseDir = mkdtempSync(path.join(os.tmpdir(), 'dev-brain-batch-'));
  const repoDir = path.join(baseDir, 'repo');
  const dataDir = path.join(baseDir, 'data');
  try {
    mkdirSync(repoDir, { recursive: true });
    git(repoDir, 'init', '-b', 'main');
    git(repoDir, 'config', 'user.email', 'test@example.com');
    git(repoDir, 'config', 'user.name', 'Test User');
    git(repoDir, 'config', 'commit.gpgsign', 'false');

    write(repoDir, 'shared.txt', 'line1\nbase\nline3\n');
    commitAll(repoDir, 'init');

    git(repoDir, 'checkout', '-b', 'dev-brain/conflict-branch');
    write(repoDir, 'shared.txt', 'line1\ntheirs\nline3\n');
    write(repoDir, 'branch-only.txt', 'branch new\n');
    commitAll(repoDir, 'conflict work');
    git(repoDir, 'checkout', 'main');

    git(repoDir, 'checkout', '-b', 'dev-brain/clean-branch');
    write(repoDir, 'clean.txt', 'clean new\n');
    commitAll(repoDir, 'clean work');
    git(repoDir, 'checkout', 'main');

    write(repoDir, 'shared.txt', 'line1\nours\nline3\n');
    commitAll(repoDir, 'main work');

    const harnessPresets = { getDataDir: () => dataDir } as unknown as HarnessPresetsService;
    const sessionsRepo = new MemoryRepo<any>([
      {
        id: 's-conflict',
        ownerId: 'u1',
        projectId: 'p1',
        title: 'Конфликтная сессия',
        origin: null,
        worktree: worktreeStub('dev-brain/conflict-branch', '2027-01-01T10:00:00.000Z'),
        worktreeDisabled: false,
        createdAt: new Date('2027-01-01T10:00:00.000Z'),
      },
      {
        id: 's-clean',
        ownerId: 'u1',
        projectId: 'p1',
        title: 'Чистая сессия',
        origin: null,
        worktree: worktreeStub('dev-brain/clean-branch', '2027-01-01T11:00:00.000Z'),
        worktreeDisabled: false,
        createdAt: new Date('2027-01-01T11:00:00.000Z'),
      },
    ]);
    const projectsRepo = new MemoryRepo<any>([
      { id: 'p1', ownerId: 'u1', name: 'repo', path: repoDir },
    ]);
    const runsRepo = new MemoryRepo<any>([]);
    const jobs = new WorktreeMergeJobsService(harnessPresets);
    const worktrees = new WorktreesService(harnessPresets);
    const service = new SessionsService(
      sessionsRepo as any,
      new MemoryRepo<any>([]) as any,
      runsRepo as any,
      projectsRepo as any,
      new MemoryRepo<any>([]) as any,
      harnessPresets,
      worktrees,
      jobs,
      { getEffective: async () => ({}) } as any,
      { list: async () => ({ tasks: [] }) } as any,
      {} as any,
      {} as any,
      {} as any,
    );

    const pending = await service.pendingWorktreeMerges('u1', 'p1');
    assert.equal(pending.length, 2);
    assert.equal(pending[0].sessionId, 's-conflict');
    assert.equal(pending[0].hasConflicts, true);
    assert.deepEqual(pending[0].conflicts, ['shared.txt']);
    assert.equal(pending[1].sessionId, 's-clean');
    assert.equal(pending[1].hasConflicts, false);

    const blocked = await service.mergeAllWorktrees('u1', { projectId: 'p1' });
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.merged.length, 0);
    assert.equal(blocked.remaining, 2);
    assert.equal(blocked.conflict?.sessionId, 's-conflict');
    assert.ok(blocked.conflict?.conflictId);
    assert.deepEqual(blocked.conflict?.conflicts, ['shared.txt']);
    assert.equal(blocked.conflictId, blocked.conflict?.conflictId);
    assert.equal(
      sessionsRepo.items.find((item) => item.id === 's-conflict').worktree.mergedAt,
      null,
    );
    assert.equal(
      sessionsRepo.items.find((item) => item.id === 's-clean').worktree.mergedAt,
      null,
    );
    assert.equal(readFileSync(path.join(repoDir, 'shared.txt'), 'utf8'), 'line1\nours\nline3\n');

    const batchPath = jobs.batchPath(repoDir, blocked.batchId);
    assert.equal(existsSync(batchPath), true);
    const stored = JSON.parse(readFileSync(batchPath, 'utf8'));
    assert.equal(stored.status, 'blocked');
    assert.equal(stored.entries[0].status, 'blocked');
    assert.equal(stored.entries[1].status, 'pending');

    // Bulk-сохранение валидирует весь список до применения изменений.
    await assert.rejects(
      service.saveWorktreeConflictFiles('u1', 's-conflict', [
        { path: 'shared.txt', content: 'line1\nresolved\nline3\n', resolved: true },
        { path: 'missing.txt', content: 'x', resolved: true },
      ]),
      (error: any) => {
        const body = error?.getResponse?.();
        assert.equal(body?.code, 'NOT_FOUND');
        return true;
      },
    );
    const stillUnresolved = await service.getWorktreeConflict('u1', 's-conflict');
    assert.equal(stillUnresolved?.resolvedFiles, 0);

    const saved = await service.saveWorktreeConflictFiles('u1', 's-conflict', [
      { path: 'shared.txt', content: 'line1\nresolved\nline3\n', resolved: true },
    ]);
    assert.equal(saved.files.length, 1);
    assert.equal(saved.files[0].path, 'shared.txt');
    assert.equal(saved.conflict.resolvedFiles, 1);
    assert.equal(saved.conflict.unresolvedFiles, 0);

    const completed = await service.completeWorktreeConflict('u1', 's-conflict');
    assert.ok(completed.session.worktree?.mergedAt);
    assert.ok(completed.batch);
    assert.equal(completed.batch?.status, 'completed');
    assert.equal(completed.batch?.merged.length, 2);
    assert.equal(completed.batch?.remaining, 0);
    assert.equal(completed.batch?.conflict, null);
    assert.equal(
      sessionsRepo.items.find((item) => item.id === 's-clean').worktree.mergedAt !== null,
      true,
    );
    assert.equal(readFileSync(path.join(repoDir, 'shared.txt'), 'utf8'), 'line1\nresolved\nline3\n');
    assert.equal(readFileSync(path.join(repoDir, 'branch-only.txt'), 'utf8'), 'branch new\n');
    assert.equal(readFileSync(path.join(repoDir, 'clean.txt'), 'utf8'), 'clean new\n');
    assert.equal(git(repoDir, 'branch', '--list', 'dev-brain/conflict-branch'), '');
    assert.equal(git(repoDir, 'branch', '--list', 'dev-brain/clean-branch'), '');
    assert.equal(git(repoDir, 'status', '--porcelain'), '');

    const headAfterMerge = git(repoDir, 'rev-parse', 'HEAD');
    const resumed = await service.mergeAllWorktrees('u1', {
      batchId: completed.batch!.batchId,
    });
    assert.equal(resumed.status, 'completed');
    assert.equal(resumed.batchId, completed.batch!.batchId);
    assert.equal(resumed.merged.length, 2);
    assert.equal(resumed.remaining, 0);
    assert.equal(git(repoDir, 'rev-parse', 'HEAD'), headAfterMerge);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});
