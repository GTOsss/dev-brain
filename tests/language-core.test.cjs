'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const core = require('../packages/language-core/src/index.cjs');

test('манифесты встроенных паков валидны и совместимы с engine', () => {
  for (const dir of ['js-ts', 'json', 'markdown']) {
    const manifestPath = path.join(__dirname, '..', 'language-packs', dir, 'pack.json');
    const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const result = core.validatePackManifest(raw);
    assert.equal(result.ok, true, `${dir}: ${JSON.stringify(result.errors)}`);
    assert.equal(core.isEngineCompatible(result.value.engine), true);
  }
});

test('валидация манифеста отклоняет некорректный пак', () => {
  const result = core.validatePackManifest({
    id: 'bad id!',
    name: '',
    version: '1.0.0',
    engine: '>=1.0.0',
    languages: [{ id: 'x', extensions: 'not-an-array' }],
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.length > 0);
});

test('isEngineCompatible поддерживает диапазоны', () => {
  assert.equal(core.isEngineCompatible('>=1.0.0'), true);
  assert.equal(core.isEngineCompatible('^1.0.0'), true);
  assert.equal(core.isEngineCompatible('^2.0.0'), false);
  assert.equal(core.isEngineCompatible('>=0.5.0'), true);
  assert.equal(core.isEngineCompatible('>=2.0.0'), false);
});

function makeRegistry() {
  return {
    languages: [
      {
        id: 'json',
        aliases: ['JSON'],
        extensions: ['.json'],
        filenames: [],
        filenamePatterns: [],
        capabilities: {},
        servers: [],
        packId: 'json',
        enabled: true,
        name: 'JSON',
        mimetypes: [],
      },
      {
        id: 'jsonc',
        aliases: ['JSON with Comments'],
        extensions: ['.jsonc', '.eslintrc'],
        filenames: ['tsconfig.json', 'jsconfig.json'],
        filenamePatterns: ['tsconfig.*.json'],
        capabilities: {},
        servers: [],
        packId: 'json',
        enabled: true,
        name: 'JSONC',
        mimetypes: [],
      },
      {
        id: 'typescript',
        aliases: ['TypeScript', 'ts'],
        extensions: ['.ts', '.tsx'],
        filenames: [],
        filenamePatterns: [],
        firstLine: '^#!.*\\bts-node\\b',
        capabilities: {},
        servers: [],
        packId: 'js-ts',
        enabled: true,
        name: 'TypeScript',
        mimetypes: [],
      },
      {
        id: 'foo',
        aliases: [],
        extensions: ['.foo'],
        filenames: [],
        filenamePatterns: [],
        capabilities: {},
        servers: [],
        packId: 'foo',
        enabled: false,
        name: 'Foo',
        mimetypes: [],
      },
    ],
  };
}

test('detectLanguage: приоритет associations → filenames → extensions → firstLine', () => {
  const registry = makeRegistry();
  assert.equal(
    detect(registry, 'src/data.txt', '', { files: { associations: { '*.txt': 'jsonc' } } }).languageId,
    'jsonc',
  );
  assert.equal(detect(registry, 'tsconfig.json', '').languageId, 'jsonc');
  assert.equal(detect(registry, 'src/app.tsx', '').languageId, 'typescript');
  assert.equal(detect(registry, 'script', '#!/usr/bin/env ts-node').languageId, 'typescript');
  assert.equal(detect(registry, 'src/app.foo', '').languageId, null);
});

function detect(registry, filePath, firstLine, settings) {
  return core.detectLanguage(registry, { path: filePath, firstLine, settings });
}

test('detectLanguage: отключённый пак не участвует, associations учитывает glob', () => {
  const registry = makeRegistry();
  assert.equal(
    core.detectLanguage(registry, {
      path: 'nested/dir/CONFIG.SPEC.FOO',
      settings: { files: { associations: { '**/*.foo': 'typescript' } } },
    }).languageId,
    'typescript',
  );
  assert.equal(
    core.detectLanguage(registry, {
      path: 'nested/config.foo',
      settings: { files: { associations: { '*.foo': 'foo' } } },
    }).languageId,
    null,
  );
});

test('remapSemanticTokens переводит индексы легенды провайдера в каноническую', () => {
  const providerLegend = {
    tokenTypes: ['variable', 'class', 'unknownType'],
    tokenModifiers: ['readonly', 'unknownModifier', 'static'],
  };
  // строка 2, старт 4, длина 3, тип class(1) → канонический class(2),
  // модификаторы readonly(bit0) + static(bit2) → declaration? нет: readonly(bit0)+static(bit3)
  const data = [2, 4, 3, 1, 1 | 4];
  const remapped = core.remapSemanticTokens(data, providerLegend);
  assert.deepEqual(remapped, [
    2,
    4,
    3,
    core.SEMANTIC_TOKEN_TYPES.indexOf('class'),
    (1 << core.SEMANTIC_TOKEN_MODIFIERS.indexOf('readonly')) |
      (1 << core.SEMANTIC_TOKEN_MODIFIERS.indexOf('static')),
  ]);
});

test('remapSemanticTokens: неизвестный тип становится type=0, пустые данные не падают', () => {
  const providerLegend = { tokenTypes: ['unknown'], tokenModifiers: [] };
  assert.deepEqual(core.remapSemanticTokens([0, 0, 1, 0, 0], providerLegend), [0, 0, 1, 0, 0]);
  assert.deepEqual(core.remapSemanticTokens([], null), []);
  assert.deepEqual(core.remapSemanticTokens(null, providerLegend), []);
});
