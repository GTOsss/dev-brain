import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  buildTaskSpecCompletionItems,
  collectTaskSpecPaths,
  getTaskSpecCompletionContext,
  isTaskFilePath,
} from '../src/languages/providers/task-spec-completion';

test('task-spec-completion: контекст внутри блочного списка spec', () => {
  const text = ['---', 'title: Тест', 'spec:', '  - 8-ai', '---', 'body'].join('\n');
  const context = getTaskSpecCompletionContext(text, { line: 3, character: 6 });
  assert.ok(context);
  assert.deepEqual(context.range, {
    start: { line: 3, character: 4 },
    end: { line: 3, character: 8 },
  });
  assert.equal(context.prefix, '8-');
  assert.equal(context.insertPrefix, '');
});

test('task-spec-completion: список другого поля не считается spec', () => {
  const text = ['---', 'title: Тест', 'source:', '  - jira', '---'].join('\n');
  const context = getTaskSpecCompletionContext(text, { line: 3, character: 7 });
  assert.equal(context, null);
});

test('task-spec-completion: пустой spec и inline-массив', () => {
  const emptyKey = ['---', 'spec:', '---'].join('\n');
  const atKey = getTaskSpecCompletionContext(emptyKey, { line: 1, character: 5 });
  assert.ok(atKey);
  assert.deepEqual(atKey.range, {
    start: { line: 1, character: 5 },
    end: { line: 1, character: 5 },
  });
  assert.equal(atKey.insertPrefix, ' ');

  const emptyArrayLine = 'spec: []';
  const inside = getTaskSpecCompletionContext(['---', emptyArrayLine, '---'].join('\n'), {
    line: 1,
    character: emptyArrayLine.indexOf(']'),
  });
  assert.ok(inside);
  assert.equal(inside.prefix, '');
  assert.deepEqual(inside.range.start, { line: 1, character: 7 });
  assert.deepEqual(inside.range.end, { line: 1, character: 7 });

  const afterArray = getTaskSpecCompletionContext(
    ['---', emptyArrayLine, '---'].join('\n'),
    { line: 1, character: emptyArrayLine.length },
  );
  assert.ok(afterArray);
  assert.equal(afterArray.prefix, '');
  assert.deepEqual(afterArray.range, {
    start: { line: 1, character: 6 },
    end: { line: 1, character: 8 },
  });
  assert.equal(afterArray.insertPrefix, '');

  const inlineLine = 'spec: [8-ai, 8-ta]';
  const inlineStart = inlineLine.indexOf('8-ta');
  const inline = getTaskSpecCompletionContext(['---', inlineLine, '---'].join('\n'), {
    line: 1,
    character: inlineStart + 2,
  });
  assert.ok(inline);
  assert.equal(inline.prefix, '8-');
  assert.deepEqual(inline.range, {
    start: { line: 1, character: inlineStart },
    end: { line: 1, character: inlineStart + 4 },
  });
});

test('task-spec-completion: тело и отсутствие frontmatter не дают контекст', () => {
  const noFrontmatter = ['# Заголовок', 'spec:', '  - 8-ai'].join('\n');
  assert.equal(getTaskSpecCompletionContext(noFrontmatter, { line: 2, character: 6 }), null);

  const body = ['---', 'spec: []', '---', 'spec:', '  - 8-ai'].join('\n');
  assert.equal(getTaskSpecCompletionContext(body, { line: 4, character: 6 }), null);
});

test('task-spec-completion: определение файла задачи', () => {
  const project = path.resolve('/tmp/project');
  assert.equal(
    isTaskFilePath(project, path.join(project, '.task-manager', 't-1.md')),
    true,
  );
  assert.equal(
    isTaskFilePath(project, path.join(project, '.task-manager', 'todo', 't-1.md')),
    false,
  );
  assert.equal(
    isTaskFilePath(project, path.join(project, '.task-manager', 'done', 't-1.md')),
    false,
  );
  assert.equal(
    isTaskFilePath(project, path.join(project, '.task-manager', 'README.md')),
    false,
  );
  assert.equal(isTaskFilePath(project, path.join(project, '.spec', 't.md')), false);
  assert.equal(isTaskFilePath(project, path.join(project, '..', 'other', 't.md')), false);
});

test('task-spec-completion: сбор разделов и файлов .spec/', async () => {
  const project = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-brain-spec-completion-'));
  try {
    const specRoot = path.join(project, '.spec');
    await fs.mkdir(path.join(specRoot, '2-архитектура'), { recursive: true });
    await fs.mkdir(path.join(specRoot, '10-задачи-и-спецификация'), { recursive: true });
    await fs.writeFile(path.join(specRoot, 'README.md'), '# Спека');
    await fs.writeFile(path.join(specRoot, '2-архитектура', '2-архитектура.md'), '# Архитектура');
    await fs.writeFile(path.join(specRoot, '2-архитектура', 'notes.txt'), 'ignored');
    await fs.writeFile(
      path.join(specRoot, '10-задачи-и-спецификация', '10-1-таск-менеджер.md'),
      '# Таск-менеджер',
    );

    const entries = await collectTaskSpecPaths(project);
    assert.deepEqual(
      entries.map((entry) => `${entry.kind}:${entry.relativePath}`),
      [
        'section:2-архитектура',
        'file:2-архитектура/2-архитектура.md',
        'section:10-задачи-и-спецификация',
        'file:10-задачи-и-спецификация/10-1-таск-менеджер.md',
      ],
    );

    const items = buildTaskSpecCompletionItems(entries.slice(0, 2), {
      range: {
        start: { line: 1, character: 5 },
        end: { line: 1, character: 5 },
      },
      prefix: '',
      insertPrefix: ' ',
    });
    assert.equal(items.length, 2);
    assert.equal(items[0].label, '2-архитектура');
    assert.equal(items[0].detail, 'Раздел спецификации');
    const firstEdit = items[0].textEdit as { newText?: string } | undefined;
    const secondEdit = items[1].textEdit as { newText?: string } | undefined;
    assert.equal(firstEdit?.newText, ' 2-архитектура');
    assert.equal(items[1].detail, 'Файл спецификации');
    assert.equal(secondEdit?.newText, ' 2-архитектура/2-архитектура.md');
  } finally {
    await fs.rm(project, { recursive: true, force: true });
  }
});

test('task-spec-completion: нет .spec/ — пустой список без ошибки', async () => {
  const project = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-brain-no-spec-'));
  try {
    assert.deepEqual(await collectTaskSpecPaths(project), []);
  } finally {
    await fs.rm(project, { recursive: true, force: true });
  }
});
