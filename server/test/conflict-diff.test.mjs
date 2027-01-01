import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildConflictDiffModel,
  combineConflictSides,
  computeConflictWordDiff,
  prepareConflictDiff,
} from '../../web/src/modules/workspace/conflictDiff.ts';
import { parseConflictBlocks } from '../../web/src/modules/sessions/conflictMarkers.ts';

const baseText = [
  'prefix',
  'same',
  'value = 1',
  'middle',
  'same',
  'value = 2',
  'middle',
  'same',
  'value = 3',
  'tail',
  '',
].join('\n');

const oursText = baseText
  .replace('value = 1', 'value = ours')
  .replace('value = 3', 'value = ours');
const theirsText = baseText
  .replace('value = 1', 'value = theirs')
  .replace('value = 3', 'value = theirs');

const resultText = [
  'prefix',
  'same',
  '<<<<<<< main',
  'value = ours',
  '=======',
  'value = theirs',
  '>>>>>>> branch',
  'middle',
  'same',
  'value = 2',
  'middle',
  'same',
  '<<<<<<< main',
  'value = ours',
  '=======',
  'value = theirs',
  '>>>>>>> branch',
  'tail',
  '',
].join('\n');

function blocksWithBases() {
  const parsed = parseConflictBlocks(resultText);
  const bases = ['value = 1\n', 'value = 3\n'];
  return parsed.map((block, index) => ({
    ...block,
    base: bases[index],
  }));
}

test('трёхсторонний diff выравнивает чанки и точно сопоставляет повторяющиеся блоки', () => {
  const staticDiff = prepareConflictDiff({
    base: baseText,
    ours: oursText,
    theirs: theirsText,
  });
  const model = buildConflictDiffModel(staticDiff, resultText, blocksWithBases());

  const kinds = model.chunks.map((chunk) => chunk.kind);
  assert.deepEqual(kinds, [
    'unchanged',
    'conflict',
    'unchanged',
    'conflict',
    'unchanged',
  ]);

  const conflicts = model.chunks.filter((chunk) => chunk.kind === 'conflict');
  assert.equal(conflicts.length, 2);
  assert.deepEqual(conflicts[0].base, {
    startLine: 2,
    endLine: 3,
    lines: conflicts[0].base.lines,
  });
  assert.deepEqual(
    {
      start: conflicts[0].ours.startLine,
      end: conflicts[0].ours.endLine,
      resultStart: conflicts[0].result.startLine,
      resultEnd: conflicts[0].result.endLine,
    },
    { start: 2, end: 3, resultStart: 2, resultEnd: 7 },
  );
  assert.deepEqual(
    {
      start: conflicts[1].ours.startLine,
      end: conflicts[1].ours.endLine,
      resultStart: conflicts[1].result.startLine,
      resultEnd: conflicts[1].result.endLine,
    },
    { start: 8, end: 9, resultStart: 12, resultEnd: 17 },
  );

  assert.equal(model.blocks.length, 2);
  assert.deepEqual(model.blocks[0].result, { startLine: 2, endLine: 7 });
  assert.deepEqual(model.blocks[1].result, { startLine: 12, endLine: 17 });
  // Повторяющийся фрагмент «value = ours» должен попасть во второе вхождение,
  // а не в первое (ошибка старого поиска через indexOf).
  assert.deepEqual(model.blocks[0].ours, { startLine: 2, endLine: 3 });
  assert.deepEqual(model.blocks[1].ours, { startLine: 8, endLine: 9 });
  assert.deepEqual(model.blocks[0].theirs, { startLine: 2, endLine: 3 });
  assert.deepEqual(model.blocks[1].theirs, { startLine: 8, endLine: 9 });
  assert.deepEqual(model.blocks[0].base, { startLine: 2, endLine: 3 });
  assert.deepEqual(model.blocks[1].base, { startLine: 8, endLine: 9 });

  const conflictLines = conflicts[1].result.lines;
  assert.equal(conflictLines.length, 5);
  for (const line of conflictLines) {
    assert.equal(line.status, 'conflict');
    assert.equal(line.blockIndex, 1);
  }

  // Живой разбор маркеров не содержит base — модель всё равно берёт точный
  // базовый диапазон из выровненного чанка (то же самое делает UI панелей).
  const liveModel = buildConflictDiffModel(
    staticDiff,
    resultText,
    parseConflictBlocks(resultText),
  );
  assert.deepEqual(liveModel.blocks[0].base, { startLine: 2, endLine: 3 });
  assert.deepEqual(liveModel.blocks[1].base, { startLine: 8, endLine: 9 });
  assert.deepEqual(liveModel.blocks[1].ours, { startLine: 8, endLine: 9 });
});

test('подсветка изменений на уровне строк и слов для ours/theirs/base/result', () => {
  const staticDiff = prepareConflictDiff({
    base: baseText,
    ours: oursText,
    theirs: theirsText,
  });
  const model = buildConflictDiffModel(staticDiff, resultText, blocksWithBases());
  const firstConflict = model.chunks.find(
    (chunk) => chunk.kind === 'conflict' && chunk.blockIndices.includes(0),
  );
  assert.ok(firstConflict);

  const baseLine = firstConflict.base.lines[0];
  assert.ok(baseLine);
  assert.ok(['modified', 'removed'].includes(baseLine.status));
  assert.ok(baseLine.words && baseLine.words.length > 0);

  const oursLine = firstConflict.ours.lines[0];
  assert.equal(oursLine.status, 'modified');
  assert.ok(oursLine.words && oursLine.words.length > 0);
  assert.equal(oursLine.blockIndex, 0);

  const theirsLine = firstConflict.theirs.lines[0];
  assert.equal(theirsLine.status, 'modified');
  assert.ok(theirsLine.words && theirsLine.words.length > 0);
});

test('ручная правка result создаёт отдельный чанк и не ломает выравнивание', () => {
  const staticDiff = prepareConflictDiff({
    base: baseText,
    ours: oursText,
    theirs: theirsText,
  });
  const edited = resultText.replace('value = 2', 'value = 2 edited');
  const model = buildConflictDiffModel(staticDiff, edited, blocksWithBases());
  const editChunk = model.chunks.find((chunk) => chunk.kind === 'change');
  assert.ok(editChunk);
  assert.deepEqual(
    {
      baseStart: editChunk.base.startLine,
      baseEnd: editChunk.base.endLine,
      resultStart: editChunk.result.startLine,
      resultEnd: editChunk.result.endLine,
    },
    { baseStart: 5, baseEnd: 6, resultStart: 9, resultEnd: 10 },
  );
  const resultLine = editChunk.result.lines[0];
  assert.equal(resultLine.text, 'value = 2 edited');
  assert.equal(resultLine.status, 'modified');
  assert.ok(resultLine.words && resultLine.words.length > 0);
});

test('word diff и объединение вариантов для «Принять оба»', () => {
  const diff = computeConflictWordDiff('const value = 1;', 'const value = 42;');
  assert.ok(diff.oldSegments.some((segment) => segment.kind === 'removed'));
  assert.ok(diff.newSegments.some((segment) => segment.kind === 'changed'));
  assert.equal(
    computeConflictWordDiff('same', 'same').newSegments.length,
    0,
  );

  assert.equal(combineConflictSides('a\n', 'b\n'), 'a\nb\n');
  assert.equal(combineConflictSides('a', 'b'), 'a\nb');
  assert.equal(combineConflictSides('', 'b'), 'b');
  assert.equal(combineConflictSides('a', ''), 'a');
});
