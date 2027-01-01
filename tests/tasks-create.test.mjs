import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TASKS_CREATE_MENU_OPEN_EVENT,
  TASKS_CREATE_SHORTCUT,
  isTasksCreateMenuShortcut,
} from '../web/src/shared/ui/shortcuts.ts';
import {
  TASKS_CREATE_MENU_ITEMS,
  getSpecCreateBaseSection,
  getSpecCreateInitialName,
  parseSpecDirectoryCreateInput,
  parseSpecFileCreateInput,
} from '../web/src/modules/tasks/specCreate.ts';

function insertEvent(overrides = {}) {
  const event = {
    code: 'Insert',
    key: 'Insert',
    altKey: true,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altGraph: false,
    ...overrides,
  };
  event.getModifierState = (key) => (key === 'AltGraph' ? event.altGraph : false);
  return event;
}

test('tasks-create: Alt+Insert распознаётся только как Alt+Insert без Shift/Ctrl/AltGraph', () => {
  assert.equal(TASKS_CREATE_SHORTCUT, 'Alt+Insert');
  assert.equal(TASKS_CREATE_MENU_OPEN_EVENT, 'dev-brain:tasks-open-create-menu');
  assert.equal(isTasksCreateMenuShortcut(insertEvent()), true);
  // Key-альтернатива без code (например, синтетические события)
  assert.equal(isTasksCreateMenuShortcut(insertEvent({ code: '' })), true);
  // Shift+Insert больше не открывает создание
  assert.equal(isTasksCreateMenuShortcut(insertEvent({ shiftKey: true })), false);
  assert.equal(isTasksCreateMenuShortcut(insertEvent({ altKey: false })), false);
  assert.equal(isTasksCreateMenuShortcut(insertEvent({ altKey: false, shiftKey: true })), false);
  assert.equal(isTasksCreateMenuShortcut(insertEvent({ ctrlKey: true })), false);
  assert.equal(isTasksCreateMenuShortcut(insertEvent({ metaKey: true })), false);
  assert.equal(isTasksCreateMenuShortcut(insertEvent({ altGraph: true })), false);
  assert.equal(isTasksCreateMenuShortcut(insertEvent({ code: 'KeyT', key: 't' })), false);
});

test('tasks-create: меню выбора содержит директорию, спеку и задачу', () => {
  assert.deepEqual(
    TASKS_CREATE_MENU_ITEMS.map((item) => item.id),
    ['directory', 'spec', 'task'],
  );
  assert.equal(TASKS_CREATE_MENU_ITEMS.every((item) => item.label.length > 0), true);
  assert.equal(new Set(TASKS_CREATE_MENU_ITEMS.map((item) => item.id)).size, 3);
  assert.match(TASKS_CREATE_MENU_ITEMS.find((item) => item.id === 'spec').label, /Спека/);
  assert.match(TASKS_CREATE_MENU_ITEMS.find((item) => item.id === 'task').label, /Задача/);
});

test('tasks-create: создание спеки — двухуровневый путь и авто-расширение .md', () => {
  const full = parseSpecFileCreateInput('5-редактор/5-4-новая-фича.md');
  assert.equal(full.ok, true);
  assert.equal(full.section, '5-редактор');
  assert.equal(full.relativePath, '5-редактор/5-4-новая-фича.md');
  assert.equal(full.projectPath, '.spec/5-редактор/5-4-новая-фича.md');

  const noExt = parseSpecFileCreateInput('5-редактор/5-4-новая-фича');
  assert.equal(noExt.ok, true);
  assert.equal(noExt.fileName, '5-4-новая-фича.md');
  assert.equal(noExt.projectPath, '.spec/5-редактор/5-4-новая-фича.md');

  const withBase = parseSpecFileCreateInput('5-4-новая', '5-редактор');
  assert.equal(withBase.ok, true);
  assert.equal(withBase.relativePath, '5-редактор/5-4-новая.md');

  const explicitSection = parseSpecFileCreateInput('9-новый/файл.md', '5-редактор');
  assert.equal(explicitSection.ok, true);
  assert.equal(explicitSection.relativePath, '9-новый/файл.md');

  const withPrefix = parseSpecFileCreateInput('.spec/5-редактор/файл.md');
  assert.equal(withPrefix.ok, true);
  assert.equal(withPrefix.relativePath, '5-редактор/файл.md');
});

test('tasks-create: вложенные пути и пустые имена спеки отклоняются с понятной ошибкой', () => {
  const nested = parseSpecFileCreateInput('5-редактор/подпапка/файл.md');
  assert.equal(nested.ok, false);
  assert.match(nested.error, /два уровня|не поддерживаются/);

  const nestedWithBase = parseSpecFileCreateInput('подпапка/файл.md', '5-редактор');
  // Два сегмента — это раздел/файл, а не вложенность: трактуется как раздел «подпапка».
  assert.equal(nestedWithBase.ok, true);
  assert.equal(nestedWithBase.relativePath, 'подпапка/файл.md');

  const deep = parseSpecFileCreateInput('a/b/c.md', '5-редактор');
  assert.equal(deep.ok, false);

  const bareWithoutBase = parseSpecFileCreateInput('файл.md');
  assert.equal(bareWithoutBase.ok, false);
  assert.match(bareWithoutBase.error, /Укажите раздел/);

  const empty = parseSpecFileCreateInput('   ');
  assert.equal(empty.ok, false);

  const emptyPart = parseSpecFileCreateInput('5-редактор//файл.md');
  assert.equal(emptyPart.ok, false);

  const invalidChars = parseSpecFileCreateInput('5-редактор/файл<>.md');
  assert.equal(invalidChars.ok, false);
  assert.match(invalidChars.error, /недопустимые символы/);

  const dotName = parseSpecFileCreateInput('5-редактор/.md');
  assert.equal(dotName.ok, false);

  const parent = parseSpecFileCreateInput('5-редактор/../файл.md');
  assert.equal(parent.ok, false);
});

test('tasks-create: директория в .spec/ — только один уровень', () => {
  const ok = parseSpecDirectoryCreateInput('11-новый-раздел');
  assert.equal(ok.ok, true);
  assert.equal(ok.name, '11-новый-раздел');
  assert.equal(ok.projectPath, '.spec/11-новый-раздел');

  const prefixed = parseSpecDirectoryCreateInput('.spec/11-новый-раздел');
  assert.equal(prefixed.ok, true);
  assert.equal(prefixed.projectPath, '.spec/11-новый-раздел');

  const nested = parseSpecDirectoryCreateInput('11-раздел/подпапка');
  assert.equal(nested.ok, false);
  assert.match(nested.error, /один уровень/);

  const backslash = parseSpecDirectoryCreateInput('11-раздел\\подпапка');
  assert.equal(backslash.ok, false);

  const empty = parseSpecDirectoryCreateInput('');
  assert.equal(empty.ok, false);

  const parent = parseSpecDirectoryCreateInput('..');
  assert.equal(parent.ok, false);
});

test('tasks-create: предзаполнение раздела спеки по курсору дерева', () => {
  assert.equal(getSpecCreateBaseSection('8-ai-сессии/8-4-обзорщик.md'), '8-ai-сессии');
  assert.equal(getSpecCreateBaseSection('8-ai-сессии'), '8-ai-сессии');
  assert.equal(getSpecCreateBaseSection(null), null);
  assert.equal(getSpecCreateBaseSection(''), null);

  assert.equal(getSpecCreateInitialName('spec', '8-ai-сессии/8-4-обзорщик.md'), '8-ai-сессии/');
  assert.equal(getSpecCreateInitialName('spec', null), '');
  assert.equal(getSpecCreateInitialName('directory', '8-ai-сессии'), '');
});
