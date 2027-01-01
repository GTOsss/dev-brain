import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildComposerTaskWarnings,
  extractComposerTaskIds,
  getDraftWorktreeTasks,
  planAutoDraftWorktree,
  resolveWorktreeToggle,
} from '../../web/src/modules/sessions/composerTaskState.ts';

function task(overrides = {}) {
  return {
    id: 't-1',
    path: '.task-manager/t-1.md',
    title: 'Задача один',
    status: 'ready',
    executingSession: null,
    type: 'feat',
    scope: null,
    priority: 5,
    spec: [],
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
    source: 'local',
    externalId: null,
    externalUrl: null,
    worktree: false,
    hasBody: true,
    ...overrides,
  };
}

function worktree(overrides = {}) {
  return {
    branch: 'dev-brain/zadacha-t-1',
    path: '/tmp/worktree',
    baseBranch: 'main',
    taskId: 't-1',
    taskTitle: 'Задача один',
    createdAt: '2027-01-01T00:00:00.000Z',
    mergedAt: null,
    missingAt: null,
    ...overrides,
  };
}

test('предупреждения по задачам черновика: ready молчит, draft/done/in-progress/missing показываются', () => {
  const tasks = [
    task({ id: 'ready', status: 'ready', title: 'Готовая' }),
    task({ id: 'draft', status: 'draft', title: 'Черновик' }),
    task({ id: 'done', status: 'done', title: 'Сделанная' }),
    task({
      id: 'busy',
      status: 'in-progress',
      title: 'Занятая',
      executingSession: { id: 's-other', title: 'Сессия-исполнитель' },
    }),
    task({
      id: 'own',
      status: 'in-progress',
      title: 'Своя',
      executingSession: { id: 's-own', title: 'Своя сессия' },
    }),
  ];
  const paths = [
    '.task-manager/ready.md',
    '.task-manager/draft.md',
    '.task-manager/done.md',
    '.task-manager/busy.md',
    '.task-manager/own.md',
    '.task-manager/missing.md',
  ];
  const warnings = buildComposerTaskWarnings(tasks, paths, 's-own');
  assert.deepEqual(
    warnings.map((warning) => [warning.kind, warning.status, warning.taskId]),
    [
      ['preparation', 'draft', 'draft'],
      ['preparation', 'done', 'done'],
      ['in-progress', 'in-progress', 'busy'],
      ['missing', 'missing', 'missing'],
    ],
  );
  assert.match(warnings[0].message, /подготовительная работа/);
  assert.match(warnings[0].message, /Черновик/);
  assert.match(warnings[1].message, /Выполнено/);
  assert.match(warnings[2].message, /Сессия-исполнитель/);
  assert.match(warnings[2].message, /Запуск будет заблокирован/);
  assert.equal(warnings[2].executingSessionId, 's-other');
  assert.match(warnings[3].message, /недоступна/);

  // Задача в in-progress своей сессией не предупреждает.
  assert.deepEqual(
    buildComposerTaskWarnings(
      [task({ id: 'own', status: 'in-progress', executingSession: { id: 's-own', title: 'Своя' } })],
      ['.task-manager/own.md'],
      's-own',
    ),
    [],
  );
  // Пока задачи грузятся, отсутствующие не считаем недоступными.
  assert.deepEqual(
    buildComposerTaskWarnings([], ['.task-manager/load.md'], 's-1', { tasksLoading: true }),
    [],
  );
  // Убрали чип — предупреждений нет.
  assert.deepEqual(buildComposerTaskWarnings(tasks, [], 's-own'), []);
});

test('режим RO: задачи черновика — только контекст, без предупреждений и автопред-создания worktree', () => {
  const tasks = [
    task({ id: 'draft', status: 'draft', title: 'Черновик', worktree: true }),
    task({ id: 'done', status: 'done', title: 'Сделанная' }),
  ];
  const paths = ['.task-manager/draft.md', '.task-manager/done.md'];
  assert.deepEqual(
    buildComposerTaskWarnings(tasks, paths, 's-ro', { roMode: true }),
    [],
  );
  assert.equal(
    planAutoDraftWorktree({
      sessionId: 's-ro',
      worktree: null,
      worktreeDisabled: false,
      sessionStarted: false,
      busy: false,
      draftTaskIds: ['draft', 'done'],
      draftWorktreeTasks: tasks.filter((item) => item.worktree),
      attemptedKeys: new Set(),
      roMode: true,
    }),
    null,
  );
});

test('предупреждение worktree-done для задачи, отмеченной done в worktree активной сессии', () => {
  const taskDoneInWorktree = task({
    id: 'wt-done',
    title: 'Готова в ветке',
    status: 'ready',
    worktree: true,
    worktreeDone: {
      sessionId: 's-wt',
      sessionTitle: 'Сессия в ветке',
      branch: 'dev-brain/gotova-s-wt',
    },
  });
  const warnings = buildComposerTaskWarnings(
    [taskDoneInWorktree],
    ['.task-manager/wt-done.md'],
    's-other',
  );
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].kind, 'worktree-done');
  assert.equal(warnings[0].taskId, 'wt-done');
  assert.equal(warnings[0].worktreeDoneSessionId, 's-wt');
  assert.equal(warnings[0].worktreeDoneBranch, 'dev-brain/gotova-s-wt');
  assert.match(warnings[0].message, /отдельной ветке/);
  assert.match(warnings[0].message, /Сессия в ветке/);

  // Задача done в основной папке или выполняемая сейчас — без worktree-done.
  assert.deepEqual(
    buildComposerTaskWarnings(
      [
        task({ id: 'main-done', status: 'done', worktreeDone: taskDoneInWorktree.worktreeDone }),
        task({
          id: 'busy',
          status: 'in-progress',
          executingSession: { id: 's-busy', title: 'Занятая' },
          worktreeDone: taskDoneInWorktree.worktreeDone,
        }),
      ],
      ['.task-manager/main-done.md', '.task-manager/busy.md'],
      's-other',
    ).map((warning) => warning.kind),
    ['preparation', 'in-progress'],
  );
});

test('id задач и worktree-задачи черновика извлекаются из путей чипов в порядке следования', () => {
  assert.deepEqual(
    extractComposerTaskIds([
      '.task-manager/t-2.md',
      '.task-manager/ready/t-1.md',
      '.task-manager/t-2.md',
    ]),
    ['t-2', 't-1'],
  );
  const tasks = [
    task({ id: 't-1', worktree: false }),
    task({ id: 't-2', worktree: true }),
    task({ id: 't-3', worktree: true }),
  ];
  const listed = getDraftWorktreeTasks(tasks, [
    '.task-manager/t-1.md',
    '.task-manager/t-3.md',
    '.task-manager/t-2.md',
  ]);
  assert.deepEqual(
    listed.map((item) => item.id),
    ['t-3', 't-2'],
  );
});

test('план автопред-создания/отмены worktree из черновика', () => {
  const draftWorktree = [
    task({ id: 't-1', worktree: true, status: 'ready' }),
    task({ id: 't-2', worktree: true, status: 'ready' }),
  ];
  const base = {
    sessionId: 's-1',
    worktree: null,
    worktreeDisabled: false,
    sessionStarted: false,
    busy: false,
    draftTaskIds: ['t-1', 't-2'],
    draftWorktreeTasks: draftWorktree,
    attemptedKeys: new Set(),
  };

  // Создаётся только для первой worktree-задачи; повтор не запускается.
  assert.deepEqual(planAutoDraftWorktree(base), {
    type: 'create',
    taskId: 't-1',
    key: 's-1:t-1',
  });
  assert.equal(
    planAutoDraftWorktree({ ...base, attemptedKeys: new Set(['s-1:t-1']) }),
    null,
  );
  assert.equal(planAutoDraftWorktree({ ...base, sessionStarted: true }), null);
  assert.equal(planAutoDraftWorktree({ ...base, busy: true }), null);

  // Уже есть активный worktree (ручной или по задаче) — новый не создаётся.
  assert.equal(planAutoDraftWorktree({ ...base, worktree: worktree() }), null);
  assert.equal(
    planAutoDraftWorktree({ ...base, worktree: worktree({ taskId: null }) }),
    null,
  );

  // Убрали последний worktree-чип до отправки — отменяем пред-созданную задачей ветку.
  assert.deepEqual(
    planAutoDraftWorktree({
      ...base,
      worktree: worktree(),
      draftWorktreeTasks: [],
      draftTaskIds: [],
    }),
    { type: 'cancel', key: 's-1:cancel:dev-brain/zadacha-t-1', disableAuto: false },
  );
  // После ошибки отмены повторно не спамим тем же запросом.
  assert.equal(
    planAutoDraftWorktree({
      ...base,
      worktree: worktree(),
      draftWorktreeTasks: [],
      draftTaskIds: [],
      attemptedKeys: new Set(['s-1:cancel:dev-brain/zadacha-t-1']),
    }),
    null,
  );
  // Ручной worktree при удалении чипа не трогаем.
  assert.equal(
    planAutoDraftWorktree({
      ...base,
      worktree: worktree({ taskId: null }),
      draftWorktreeTasks: [],
      draftTaskIds: [],
    }),
    null,
  );

  // Явный отказ пользователя блокирует автопред-создание, пока задача в черновике.
  assert.equal(
    planAutoDraftWorktree({ ...base, worktreeDisabled: true }),
    null,
  );
  // Чип убрали — отказ сбрасывается, повторное добавление задачи создаст ветку снова.
  assert.deepEqual(
    planAutoDraftWorktree({
      ...base,
      worktreeDisabled: true,
      draftWorktreeTasks: [],
      draftTaskIds: [],
    }),
    { type: 'clear-disable', key: 's-1:clear-disable', disableAuto: false },
  );

  // Вмерженный/потерянный worktree не пересоздаётся.
  assert.equal(
    planAutoDraftWorktree({
      ...base,
      worktree: worktree({ mergedAt: '2027-01-01T01:00:00.000Z' }),
    }),
    null,
  );
  // Задача в in-progress не запускает автопред-создание.
  assert.equal(
    planAutoDraftWorktree({
      ...base,
      draftWorktreeTasks: [task({ id: 't-busy', worktree: true, status: 'in-progress' })],
    }),
    null,
  );
});

test('состояния тумблера «Ветка»: пред-созданный worktree можно выключить до отправки', () => {
  const precreated = resolveWorktreeToggle({
    worktree: worktree(),
    sessionStarted: false,
    canEnable: true,
  });
  assert.equal(precreated.state, 'active');
  assert.equal(precreated.active, true);
  assert.equal(precreated.clickable, true);
  assert.equal(precreated.action, 'disable');
  assert.match(precreated.title, /задачей t-1/);
  assert.match(precreated.title, /отключить/);

  // После отправки первого сообщения ветка заблокирована включённой.
  const started = resolveWorktreeToggle({
    worktree: worktree(),
    sessionStarted: true,
    canEnable: true,
  });
  assert.equal(started.state, 'active');
  assert.equal(started.active, true);
  assert.equal(started.clickable, false);
  assert.equal(started.action, null);
  assert.match(started.title, /Вмерживание/);

  // Выключенный тумблер можно включить снова (в т.ч. после отказа от автоветки).
  const off = resolveWorktreeToggle({
    worktree: null,
    sessionStarted: false,
    canEnable: true,
    worktreeDisabled: true,
  });
  assert.equal(off.state, 'off');
  assert.equal(off.clickable, true);
  assert.equal(off.action, 'enable');
  assert.match(off.title, /отключена/);

  // Во время создания/отмены — спиннер и блокировка.
  const busyOff = resolveWorktreeToggle({
    worktree: null,
    sessionStarted: false,
    canEnable: true,
    busy: true,
  });
  assert.equal(busyOff.clickable, false);
  assert.equal(busyOff.action, null);
  assert.match(busyOff.title, /Создаём/);
  const busyActive = resolveWorktreeToggle({
    worktree: worktree(),
    sessionStarted: false,
    canEnable: true,
    busy: true,
  });
  assert.equal(busyActive.active, true);
  assert.equal(busyActive.clickable, false);
  assert.match(busyActive.title, /Отключаем/);

  // Вмерженный и потерянный — выключены и заблокированы.
  assert.deepEqual(
    [
      resolveWorktreeToggle({
        worktree: worktree({ mergedAt: '2027-01-01T01:00:00.000Z' }),
      }).state,
      resolveWorktreeToggle({
        worktree: worktree({ missingAt: '2027-01-01T01:00:00.000Z' }),
      }).state,
    ],
    ['merged', 'missing'],
  );
  assert.equal(
    resolveWorktreeToggle({
      worktree: worktree({ mergedAt: '2027-01-01T01:00:00.000Z' }),
    }).clickable,
    false,
  );
});
