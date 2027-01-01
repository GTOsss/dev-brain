import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { LocalTaskProvider } from '../src/tasks/local-task.provider';
import { TasksService } from '../src/tasks/tasks.service';
import type { Session } from '../src/entities/session.entity';

function taskContent(id: string, status: string): string {
  return [
    '---',
    `title: Задача ${id}`,
    'type: feat',
    'scope: tasks',
    `status: ${status}`,
    'priority: 5',
    'createdAt: 2027-01-01T14:52:00.789Z',
    'worktree: true',
    '---',
    '',
    '## Цель',
    '',
    `Тестовая задача ${id}.`,
    '',
  ].join('\n');
}

function makeWorktreeSession(
  id: string,
  worktreePath: string,
  overrides: Partial<Session> = {},
): Session {
  return {
    id,
    title: `Сессия ${id}`,
    projectId: 'p1',
    ownerId: 'u1',
    origin: null,
    worktree: {
      branch: `dev-brain/zadacha-${id}`,
      path: worktreePath,
      baseBranch: 'main',
      taskId: 't-1',
      createdAt: '2027-01-01T15:00:00.000Z',
      mergedAt: null,
      missingAt: null,
    },
    createdAt: new Date('2027-01-01T15:00:00.000Z'),
    ...overrides,
  } as Session;
}

function createFixture(options: {
  sessions: Session[];
  runs?: Array<{ sessionId: string; status: string; createdAt?: string }>;
}) {
  const baseDir = mkdtempSync(path.join(os.tmpdir(), 'dev-brain-worktree-done-'));
  const projectPath = path.join(baseDir, 'project');
  const worktreePath = path.join(baseDir, 'worktree');
  mkdirSync(path.join(projectPath, '.task-manager'), { recursive: true });
  mkdirSync(path.join(worktreePath, '.task-manager'), { recursive: true });
  writeFileSync(path.join(projectPath, '.task-manager', 't-1.md'), taskContent('t-1', 'ready'));
  writeFileSync(path.join(worktreePath, '.task-manager', 't-1.md'), taskContent('t-1', 'done'));

  const sessions = options.sessions;
  const runs = options.runs ?? [];
  const projects = {
    findOne: async () => ({ id: 'p1', ownerId: 'u1', name: 'repo', path: projectPath }),
  };
  const sessionsRepo = {
    find: async () => sessions,
  };
  const runsRepo = {
    find: async () => runs,
  };
  const service = new TasksService(
    projects as any,
    { getEffective: async () => ({}) } as any,
    new LocalTaskProvider(),
    sessionsRepo as any,
    runsRepo as any,
  );
  return {
    baseDir,
    projectPath,
    worktreePath,
    service,
    sessions,
    session: sessions[0] as Session,
    cleanup: () => rmSync(baseDir, { recursive: true, force: true }),
  };
}

test('worktreeDone: done в файле worktree активной сессии при ready в основной папке', async () => {
  const fixture = createFixture({
    sessions: [makeWorktreeSession('s-1', path.join(os.tmpdir(), 'placeholder'))],
  });
  try {
    const session = fixture.session;
    session.worktree = {
      ...session.worktree!,
      path: fixture.worktreePath,
    };
    const before = readFileSync(
      path.join(fixture.projectPath, '.task-manager', 't-1.md'),
      'utf8',
    );
    const { tasks } = await fixture.service.list('u1', 'p1');
    assert.equal(tasks.length, 1);
    const task = tasks[0];
    assert.equal(task.status, 'ready');
    assert.equal(task.executingSession, null);
    assert.deepEqual(task.worktreeDone, {
      sessionId: 's-1',
      sessionTitle: 'Сессия s-1',
      branch: 'dev-brain/zadacha-s-1',
    });
    assert.equal(
      readFileSync(path.join(fixture.projectPath, '.task-manager', 't-1.md'), 'utf8'),
      before,
    );
  } finally {
    fixture.cleanup();
  }
});

test('worktreeDone: приоритет in-progress и done основной папки, merged/missing и отсутствие файла дают null', async () => {
  const merged = makeWorktreeSession('s-merged', '/tmp/merged', {
    worktree: {
      branch: 'dev-brain/merged',
      path: '/tmp/merged',
      baseBranch: 'main',
      taskId: 't-1',
      createdAt: '2027-01-01T16:00:00.000Z',
      mergedAt: '2027-01-01T16:30:00.000Z',
      missingAt: null,
    },
  });
  const missing = makeWorktreeSession('s-missing', '/tmp/missing', {
    worktree: {
      branch: 'dev-brain/missing',
      path: '/tmp/missing',
      baseBranch: 'main',
      taskId: 't-1',
      createdAt: '2027-01-01T17:00:00.000Z',
      mergedAt: null,
      missingAt: '2027-01-01T17:30:00.000Z',
    },
  });
  const activeBroken = makeWorktreeSession('s-broken', '/tmp/no-such-worktree', {
    worktree: {
      branch: 'dev-brain/broken',
      path: path.join(os.tmpdir(), 'definitely-missing-worktree-dir'),
      baseBranch: 'main',
      taskId: 't-1',
      createdAt: '2027-01-01T18:00:00.000Z',
      mergedAt: null,
      missingAt: null,
    },
  });
  const fixture = createFixture({ sessions: [merged, missing, activeBroken] });
  try {
    const { tasks } = await fixture.service.list('u1', 'p1');
    assert.equal(tasks[0].status, 'ready');
    assert.equal(tasks[0].worktreeDone, null);
  } finally {
    fixture.cleanup();
  }

  const activeFixture = createFixture({
    sessions: [makeWorktreeSession('s-1', '/tmp/placeholder')],
  });
  try {
    const taskPath = path.join(activeFixture.projectPath, '.task-manager', 't-1.md');
    activeFixture.session.worktree = {
      ...activeFixture.session.worktree!,
      path: activeFixture.worktreePath,
    };

    // Активный прогон приоритетнее worktreeDone.
    const runsFixture = createFixture({
      sessions: [makeWorktreeSession('s-1', '/tmp/placeholder')],
      runs: [{ sessionId: 's-1', status: 'running' }],
    });
    try {
      runsFixture.session.worktree = {
        ...runsFixture.session.worktree!,
        path: runsFixture.worktreePath,
      };
      const { tasks } = await runsFixture.service.list('u1', 'p1');
      assert.equal(tasks[0].status, 'in-progress');
      assert.deepEqual(tasks[0].executingSession, {
        id: 's-1',
        title: 'Сессия s-1',
      });
      assert.equal(tasks[0].worktreeDone, null);
    } finally {
      runsFixture.cleanup();
    }

    // Задача done в основной папке — признак не нужен.
    writeFileSync(taskPath, taskContent('t-1', 'done'));
    const { tasks: doneTasks } = await activeFixture.service.list('u1', 'p1');
    assert.equal(doneTasks[0].status, 'done');
    assert.equal(doneTasks[0].worktreeDone, null);

    // PATCH возвращает worktreeDone для задачи ready в основной папке.
    writeFileSync(taskPath, taskContent('t-1', 'draft'));
    const updated = await activeFixture.service.update('u1', 'p1', 't-1', { status: 'ready' });
    assert.equal(updated.status, 'ready');
    assert.deepEqual(updated.worktreeDone, {
      sessionId: 's-1',
      sessionTitle: 'Сессия s-1',
      branch: 'dev-brain/zadacha-s-1',
    });

    // Возврат в draft в основной папке не снимает признак (файл worktree всё ещё done).
    const backToDraft = await activeFixture.service.update('u1', 'p1', 't-1', {
      status: 'draft',
    });
    assert.equal(backToDraft.status, 'draft');
    assert.equal(backToDraft.worktreeDone?.sessionId, 's-1');
  } finally {
    activeFixture.cleanup();
  }
});

test('worktreeDone: из нескольких активных worktree выбирается самый свежий', async () => {
  const fixture = createFixture({
    sessions: [
      makeWorktreeSession('s-old', '/tmp/old', {
        worktree: {
          branch: 'dev-brain/old',
          path: '/tmp/old',
          baseBranch: 'main',
          taskId: 't-1',
          createdAt: '2027-01-01T10:00:00.000Z',
          mergedAt: null,
          missingAt: null,
        },
      }),
      makeWorktreeSession('s-new', '/tmp/new', {
        worktree: {
          branch: 'dev-brain/new',
          path: '/tmp/new',
          baseBranch: 'main',
          taskId: 't-1',
          createdAt: '2027-01-01T12:00:00.000Z',
          mergedAt: null,
          missingAt: null,
        },
      }),
    ],
  });
  try {
    for (const session of fixture.sessions) {
      session.worktree = {
        ...session.worktree!,
        path: fixture.worktreePath,
      };
    }
    const { tasks } = await fixture.service.list('u1', 'p1');
    assert.equal(tasks[0].worktreeDone?.sessionId, 's-new');
    assert.equal(tasks[0].worktreeDone?.branch, 'dev-brain/new');
  } finally {
    fixture.cleanup();
  }
});
