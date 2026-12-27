import test from 'node:test';
import assert from 'node:assert/strict';
import { DocumentStore } from '../src/languages/documents/document-store';

test('DocumentStore: инкрементальные правки UTF-16 и монотонность версий', () => {
  const store = new DocumentStore();
  store.open('file:///c%3A/project/a.ts', 'typescript', 1, 'const x = 1;\nconst y = 2;');
  // Замена цифры 1 на 42 (UTF-16 позиции, 0-based)
  const updated = store.change('file:///c%3A/project/a.ts', 2, [
    {
      range: { start: { line: 0, character: 10 }, end: { line: 0, character: 11 } },
      rangeLength: 1,
      text: '42',
    },
  ]);
  assert.ok(updated);
  assert.equal(updated?.getText(), 'const x = 42;\nconst y = 2;');
  assert.equal(updated?.version, 2);

  // Устаревшая версия игнорируется
  const stale = store.change('file:///c%3A/project/a.ts', 2, [
    { text: 'ignored' },
  ]);
  assert.equal(stale, null);
  assert.equal(store.getText('file:///c%3A/project/a.ts'), 'const x = 42;\nconst y = 2;');
});

test('DocumentStore: эмодзи занимает два UTF-16 code unit', () => {
  const store = new DocumentStore();
  const uri = 'file:///c%3A/project/emoji.ts';
  store.open(uri, 'typescript', 1, '// 😀\nconst a = "😀";');
  // В строке 1 (0-based) строка: const a = "😀";  позиция после кавычки — 11
  const updated = store.change(uri, 2, [
    {
      range: { start: { line: 1, character: 11 }, end: { line: 1, character: 13 } },
      rangeLength: 2,
      text: '🙂',
    },
  ]);
  assert.equal(updated?.getText(), '// 😀\nconst a = "🙂";');
});

test('DocumentStore: didClose удаляет документ, snapshot возвращает язык и текст', () => {
  const store = new DocumentStore();
  const uri = 'file:///c%3A/project/b.json';
  store.open(uri, 'json', 5, '{"a": 1}');
  const snapshot = store.snapshot(uri);
  assert.equal(snapshot?.languageId, 'json');
  assert.equal(snapshot?.text, '{"a": 1}');
  assert.equal(store.getLanguageId(uri), 'json');
  assert.equal(store.close(uri), true);
  assert.equal(store.get(uri), undefined);
  assert.equal(store.snapshot(uri), undefined);
  assert.equal(store.close(uri), false);
});
