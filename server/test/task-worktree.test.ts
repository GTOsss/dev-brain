import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { HarnessPresetsService } from '../src/harness/harness-presets.service';
import { SessionsService } from '../src/sessions/sessions.service';
import {
  isTaskEligibleForTaskWorktree,
  shouldAutoCreateWorktreeOnSend,
} from '../src/sessions/task-worktree';
import type { ProjectTask } from '../src/tasks/task.types';
import { WorktreesService } from '../src/worktrees/worktrees.service';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function createRepo(): { baseDir: string; repoDir: string } {
  const baseDir = mkdtempSync(path.join(os.tmpdir(), 'dev-brain-task-worktree-'));
  const repoDir = path.join(baseDir, 'repo');
  mkdirSync(repoDir, { recursive: true });
  git(repoDir, 'init', '-b', 'main');
  git(repoDir, 'config', 'user.email', 'test@example.com');
  git(repoDir, 'config', 'user.name', 'Test User');
  git(repoDir, 'config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(repoDir, 'README.md'), 'base\n');
  git(repoDir, 'add', '-A');
  git(repoDir, 'commit', '-m', 'init');
  return { baseDir, repoDir };
}

function taskFile(id: string): string {
  return [
    '---',
    `title: Задача ${id}`,
    'type: feat',
    'scope: worktree',
    'status: ready',
    'priority: 5',
    'createdAt: 2027-01-01T14:52:00.789Z',
    'worktree: true',
    '---',
    '',
    '## Цель',
    '',
    'Тестовая задача.',
    '',
  ].join('\n');
}

function makeTask(overrides: Partial<ProjectTask> = {}): ProjectTask {
  return {
    id: 't-1',
    path: '.task-manager/t-1.md',
    title: 'Задача t-1',
    status: 'ready',
    executingSession: null,
    worktreeDone: null,
    type: 'feat',
    scope: 'worktree',
    priority: 5,
    spec: [],
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
    source: 'local',
    externalId: null,
    externalUrl: null,
    worktree: true,
    hasBody: true,
    ...overrides,
  };
}

function createServiceFixture(repoDir: string, baseDir: string) {
  const session: any = {
    id: 's-1',
    ownerId: 'u1',
    projectId: 'p1',
    title: 'Сессия по задаче',
    origin: null,
    worktree: null,
    worktreeDisabled: false,
    opencodeSessionId: null,
  };
  let userMessagesCount = 0;
  let tasks: ProjectTask[] = [];

  const sessionsRepo = {
    findOne: async () => session,
    save: async (value: any) => value,
    update: async () => undefined,
    find: async () => [session],
  };
  const messagesRepo = {
    count: async () => userMessagesCount,
  };
  const runsRepo = { findOne: async () => null };
  const projectsRepo = {
    findOne: async () => ({ id: 'p1', ownerId: 'u1', name: 'repo', path: repoDir }),
    find: async () => [{ id: 'p1', ownerId: 'u1', name: 'repo', path: repoDir }],
  };
  const worktrees = new WorktreesService({
    getDataDir: () => baseDir,
  } as unknown as HarnessPresetsService);
  const tasksService = {
    list: async () => ({ tasks }),
  };
  const service = new SessionsService(
    sessionsRepo as any,
    messagesRepo as any,
    runsRepo as any,
    projectsRepo as any,
    {} as any,
    {} as any,
    worktrees,
    {} as any,
    { getEffective: async () => ({}) } as any,
    tasksService as any,
  );
  return {
    service,
    session,
    setTasks: (next: ProjectTask[]) => {
      tasks = next;
    },
    setUserMessagesCount: (count: number) => {
      userMessagesCount = count;
    },
  };
}

async function assertBadRequest(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
  await assert.rejects(promise, (error: any) => {
    assert.equal(error?.getStatus?.() ?? error?.status, 400);
    assert.match(String(error?.message ?? ''), pattern);
    return true;
  });
}

function devBrainBranches(repoDir: string): string[] {
  return git(repoDir, 'branch', '--list', 'dev-brain/*')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

test('пред-создание worktree по задаче из черновика, идемпотентность и отмена до отправки', async () => {
  const { baseDir, repoDir } = createRepo();
  try {
    mkdirSync(path.join(repoDir, '.task-manager'), { recursive: true });
    writeFileSync(path.join(repoDir, '.task-manager', 't-1.md'), taskFile('t-1'));
    const { service, session, setTasks } = createServiceFixture(repoDir, baseDir);
    setTasks([makeTask()]);

    const created = await service.enableWorktree('u1', 's-1', { taskId: 't-1' });
    assert.equal(created.worktree.taskId, 't-1');
    assert.equal(created.worktree.taskTitle, 'Задача t-1');
    assert.equal(created.worktree.taskType, 'feat');
    assert.equal(created.worktree.taskScope, 'worktree');
    assert.equal(created.worktree.sessionTitle, 'Сессия по задаче');
    assert.ok(created.worktree.branch.startsWith('dev-brain/'));
    assert.equal(session.worktree.taskId, 't-1');
    assert.equal(session.worktreeDisabled, false);
    assert.ok(created.worktree.path && existsSync(created.worktree.path));
    // Незакоммиченный файл задачи синхронизирован в worktree.
    assert.ok(existsSync(path.join(created.worktree.path!, '.task-manager', 't-1.md')));
    assert.equal(devBrainBranches(repoDir).length, 1);

    // Повторный запрос по той же/другой задаче не создаёт второй worktree.
    const again = await service.enableWorktree('u1', 's-1', { taskId: 't-2' });
    assert.equal(again.worktree.branch, created.worktree.branch);
    assert.equal(devBrainBranches(repoDir).length, 1);

    // Выключение тумблера: ветка/worktree удаляются, отказ запоминается.
    const cancelled = await service.cancelWorktree('u1', 's-1', { disableAuto: true });
    assert.equal(cancelled.worktree, null);
    assert.equal(session.worktree, null);
    assert.equal(session.worktreeDisabled, true);
    assert.deepEqual(devBrainBranches(repoDir), []);
    assert.equal(existsSync(created.worktree.path!), false);

    // Повторное включение снова создаёт ветку по задаче и сбрасывает отказ.
    const reenabled = await service.enableWorktree('u1', 's-1', { taskId: 't-1' });
    assert.equal(session.worktreeDisabled, false);
    assert.ok(reenabled.worktree.branch.startsWith('dev-brain/'));
    assert.equal(devBrainBranches(repoDir).length, 1);

    // Удаление задачи из черновика (disableAuto: false) отменяет ветку без отказа.
    await service.cancelWorktree('u1', 's-1', { disableAuto: false });
    assert.equal(session.worktree, null);
    assert.equal(session.worktreeDisabled, false);
    assert.deepEqual(devBrainBranches(repoDir), []);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('валидация задачи, ручной worktree и запрет отмены после отправки', async () => {
  const { baseDir, repoDir } = createRepo();
  try {
    const { service, session, setTasks, setUserMessagesCount } = createServiceFixture(
      repoDir,
      baseDir,
    );

    setTasks([makeTask({ id: 't-no-flag', worktree: false })]);
    await assertBadRequest(
      service.enableWorktree('u1', 's-1', { taskId: 't-no-flag' }),
      /не включён флаг/,
    );
    assert.equal(devBrainBranches(repoDir).length, 0);

    setTasks([
      makeTask({
        id: 't-busy',
        status: 'in-progress',
        executingSession: { id: 's-other', title: 'Другая сессия' },
      }),
    ]);
    await assertBadRequest(
      service.enableWorktree('u1', 's-1', { taskId: 't-busy' }),
      /уже находится в работе.*Другая сессия/,
    );
    assert.equal(devBrainBranches(repoDir).length, 0);

    setTasks([]);
    await assertBadRequest(
      service.enableWorktree('u1', 's-1', { taskId: 't-missing' }),
      /не найдена/,
    );

    // Ручное включение без задачи (taskId: null) продолжает работать.
    const manual = await service.enableWorktree('u1', 's-1');
    assert.equal(manual.worktree.taskId, null);
    assert.equal(manual.worktree.taskType, 'chore');
    assert.equal(devBrainBranches(repoDir).length, 1);

    // После отправки первого сообщения отмена пред-созданной ветки запрещена.
    setUserMessagesCount(1);
    await assertBadRequest(
      service.cancelWorktree('u1', 's-1', { disableAuto: true }),
      /только до отправки/,
    );
    assert.ok(devBrainBranches(repoDir).length === 1);
    assert.ok(session.worktree);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('onSend не создаёт автоветку при явном отказе и при уже существующем worktree', () => {
  assert.equal(shouldAutoCreateWorktreeOnSend({ worktree: null, worktreeDisabled: false }), true);
  assert.equal(shouldAutoCreateWorktreeOnSend({ worktree: null, worktreeDisabled: true }), false);
  assert.equal(
    shouldAutoCreateWorktreeOnSend({
      worktree: {
        branch: 'dev-brain/x',
        path: '/tmp/x',
        baseBranch: 'main',
        taskId: 't-1',
        createdAt: '2027-01-01T00:00:00.000Z',
        mergedAt: null,
      },
      worktreeDisabled: false,
    }),
    false,
  );
  assert.equal(isTaskEligibleForTaskWorktree(makeTask()), true);
  assert.equal(isTaskEligibleForTaskWorktree(makeTask({ status: 'draft' })), true);
  assert.equal(isTaskEligibleForTaskWorktree(makeTask({ status: 'done' })), true);
  assert.equal(isTaskEligibleForTaskWorktree(makeTask({ status: 'in-progress' })), false);
  assert.equal(isTaskEligibleForTaskWorktree(makeTask({ worktree: false })), false);
});
