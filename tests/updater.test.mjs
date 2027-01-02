import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import {
  buildLocalReleaseManifest,
  evaluateApplySchema,
  evaluateRollbackSchema,
  isReleaseApplicableToSchema,
  isReleaseCompatibleWithSchema,
  parseReleaseManifest,
  validateRemoteManifest,
} from '../scripts/release-manifest.mjs';
import {
  extractTarGzSafely,
  loadUpdaterConfig,
  publishRemoteRelease,
  runUpdaterCheck,
  verifyArchiveSignature,
} from '../scripts/updater.mjs';
import { runApplyFlow } from '../scripts/runtime-apply.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dev-brain-updater-test-'));
}

function tarHeader(name, size, typeFlag = '0') {
  const header = Buffer.alloc(512, 0);
  header.write(name.slice(0, 100), 0, 100, 'utf8');
  header.write('0000644\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  header.write('00000000000\0', 136, 12, 'ascii');
  header.write('        ', 148, 8, 'ascii');
  header.write(typeFlag, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
}

function buildTarGz(entries) {
  const blocks = [];
  for (const entry of entries) {
    const content = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(entry.content ?? '', 'utf8');
    blocks.push(tarHeader(entry.name, content.length, entry.typeFlag ?? '0'));
    if (content.length > 0) {
      blocks.push(content);
      const padding = (512 - (content.length % 512)) % 512;
      if (padding > 0) blocks.push(Buffer.alloc(padding, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(blocks));
}

function baseRemoteManifest(overrides = {}) {
  return {
    id: 'abc1234-20270101-000000',
    version: '1.2.0',
    commitHash: 'abcdef1234567890abcdef1234567890abcdef12',
    branch: 'main',
    builtAt: '2027-01-01T00:00:00.000Z',
    status: 'ready',
    changelog: '# v1.2.0 — 2027-01-01\n\n- Изменение',
    artifacts: { server: 'server', web: 'web' },
    source: 'remote',
    channel: 'stable',
    archiveUrl: '/archive.tar.gz',
    archiveSize: 0,
    sha256: '',
    schemaVersion: 1,
    minSchemaVersion: 1,
    ...overrides,
  };
}

function makeArchiveFor(manifest, extraEntries = [], omit = []) {
  const innerManifest = {
    ...manifest,
    archiveUrl: /^https?:\/\//.test(manifest.archiveUrl || '')
      ? manifest.archiveUrl
      : 'https://updates.example.com/archive.tar.gz',
    archiveSize:
      Number.isInteger(manifest.archiveSize) && manifest.archiveSize > 0 ? manifest.archiveSize : 1234,
    sha256:
      typeof manifest.sha256 === 'string' && /^[0-9a-f]{64}$/.test(manifest.sha256)
        ? manifest.sha256
        : '0'.repeat(64),
  };
  delete innerManifest.signature;
  const files = [
    { name: 'manifest.json', content: `${JSON.stringify(innerManifest, null, 2)}\n` },
    { name: 'server/main.js', content: "console.log('backend');\n" },
    { name: 'web/index.html', content: '<html></html>\n' },
  ].filter((entry) => !omit.includes(entry.name));
  return buildTarGz([...files, ...extraEntries]);
}

async function startFeed(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function serveRelease(manifestOverrides = {}, archiveFactory = null) {
  const manifest = baseRemoteManifest(manifestOverrides);
  const archive = archiveFactory
    ? archiveFactory(manifest)
    : makeArchiveFor(manifest);
  const finalManifest = {
    ...manifest,
    archiveSize: archive.length,
    sha256: crypto.createHash('sha256').update(archive).digest('hex'),
    ...manifestOverrides,
  };
  // Если передан sha256 в overrides, не перетираем его.
  if (manifestOverrides.sha256 === undefined) {
    finalManifest.sha256 = crypto.createHash('sha256').update(archive).digest('hex');
  }
  if (manifestOverrides.archiveSize === undefined) finalManifest.archiveSize = archive.length;
  const feed = await startFeed((req, res) => {
    if (req.url === '/feed.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(finalManifest));
      return;
    }
    if (req.url === '/archive.tar.gz') {
      res.writeHead(200, {
        'Content-Type': 'application/gzip',
        'Content-Length': archive.length,
      });
      res.end(archive);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  return { feed, manifest: finalManifest, archive };
}

test('манифест: обратная совместимость старых локальных манифестов и новые поля', () => {
  const legacy = parseReleaseManifest(
    {
      id: 'old-1',
      version: '0.1.0',
      commitHash: 'abc',
      branch: 'main',
      builtAt: '2026-01-01T00:00:00.000Z',
      status: 'ready',
      changelog: 'notes',
      artifacts: { server: 'server', web: 'web' },
      source: 'local',
    },
    { fallbackId: 'old-1' },
  );
  assert.equal(legacy.ok, true);
  assert.equal(legacy.manifest.source, 'local');
  assert.equal(legacy.manifest.channel, 'stable');
  assert.equal(legacy.manifest.schemaVersion, 1);
  assert.equal(legacy.manifest.minSchemaVersion, 1);

  const trulyOld = parseReleaseManifest({ status: 'ready' }, { fallbackId: 'old-2' });
  assert.equal(trulyOld.ok, true);
  assert.equal(trulyOld.manifest.source, 'local');
  assert.equal(trulyOld.manifest.channel, 'stable');

  assert.equal(parseReleaseManifest({ source: 'ftp' }, { fallbackId: 'x' }).ok, false);
  assert.equal(parseReleaseManifest({ schemaVersion: 0 }, { fallbackId: 'x' }).ok, false);
  assert.equal(
    parseReleaseManifest({ schemaVersion: 1, minSchemaVersion: 2 }, { fallbackId: 'x' }).ok,
    false,
  );
  assert.equal(parseReleaseManifest({ sha256: 'zz' }, { fallbackId: 'x' }).ok, false);

  const local = buildLocalReleaseManifest({
    id: 'local-1',
    version: '1.0.0',
    commitHash: 'abc',
    branch: 'main',
    builtAt: '2027-01-01T00:00:00.000Z',
    changelog: 'x',
    channel: 'beta',
    schemaVersion: 2,
    minSchemaVersion: 1,
  });
  assert.equal(local.source, 'local');
  assert.equal(local.channel, 'beta');
  assert.equal(local.schemaVersion, 2);
  assert.equal(local.minSchemaVersion, 1);
  assert.equal(local.status, 'ready');
});

test('совместимость схемы БД: apply/rollback/даунгрейд', () => {
  const prev = { id: 'prev', schemaVersion: 1, minSchemaVersion: 1 };
  const additive = { id: 'next', schemaVersion: 2, minSchemaVersion: 1 };
  const breaking = { id: 'next-breaking', schemaVersion: 2, minSchemaVersion: 2 };
  const downgrade = { id: 'old', schemaVersion: 1, minSchemaVersion: 1 };

  assert.equal(isReleaseCompatibleWithSchema(prev, 1), true);
  assert.equal(isReleaseCompatibleWithSchema(prev, 2), false);
  assert.equal(isReleaseCompatibleWithSchema(additive, 1), true);
  assert.equal(isReleaseCompatibleWithSchema(additive, 2), true);
  assert.equal(isReleaseCompatibleWithSchema(breaking, 1), false);

  assert.equal(isReleaseApplicableToSchema(additive, 1), true);
  assert.equal(isReleaseApplicableToSchema(downgrade, 2), false);

  const plan = evaluateApplySchema({
    release: additive,
    currentSchemaVersion: 1,
    previousRelease: null,
    canRollbackSchemaTo: false,
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.needsMigration, true);
  assert.equal(plan.toVersion, 2);

  // Любое повышение схемы защищает откат: без обратимых down-миграций
  // применение с активным предыдущим релизом отклоняется.
  const requiresRollbackPath = evaluateApplySchema({
    release: additive,
    currentSchemaVersion: 1,
    previousRelease: prev,
    canRollbackSchemaTo: false,
  });
  assert.equal(requiresRollbackPath.ok, false);

  const withRollbackPath = evaluateApplySchema({
    release: additive,
    currentSchemaVersion: 1,
    previousRelease: prev,
    canRollbackSchemaTo: true,
  });
  assert.equal(withRollbackPath.ok, true);

  const blockedBreaking = evaluateApplySchema({
    release: breaking,
    currentSchemaVersion: 1,
    previousRelease: prev,
    canRollbackSchemaTo: false,
  });
  assert.equal(blockedBreaking.ok, false);

  const allowedBreaking = evaluateApplySchema({
    release: breaking,
    currentSchemaVersion: 1,
    previousRelease: prev,
    canRollbackSchemaTo: true,
  });
  assert.equal(allowedBreaking.ok, true);

  const blockedDowngrade = evaluateApplySchema({
    release: downgrade,
    currentSchemaVersion: 2,
    previousRelease: additive,
    canRollbackSchemaTo: true,
  });
  assert.equal(blockedDowngrade.ok, false);
  assert.match(blockedDowngrade.error, /даунгрейд/);

  assert.equal(evaluateRollbackSchema(prev, 2).ok, false);
  assert.equal(evaluateRollbackSchema(additive, 2).ok, true);
});

test('schema-version.json согласован с кодом миграций', () => {
  const info = JSON.parse(
    fs.readFileSync(path.join(REPO, 'server', 'src', 'database', 'schema-version.json'), 'utf8'),
  );
  assert.equal(Number.isInteger(info.schemaVersion), true);
  assert.equal(Number.isInteger(info.minSchemaVersion), true);
  assert.equal(info.minSchemaVersion <= info.schemaVersion, true);
  assert.equal(info.migrations.length, info.schemaVersion);
  assert.equal(info.migrations[0].version, 1);
  const migrationsSource = fs.readFileSync(
    path.join(REPO, 'server', 'src', 'database', 'migrations.ts'),
    'utf8',
  );
  assert.match(migrationsSource, /CREATE TABLE IF NOT EXISTS "users"/);
  assert.match(migrationsSource, /CREATE TABLE IF NOT EXISTS "sessions"/);
  const migrateSource = fs.readFileSync(
    path.join(REPO, 'server', 'src', 'database', 'migrate.ts'),
    'utf8',
  );
  assert.match(migrateSource, /CREATE TABLE IF NOT EXISTS "schema_meta"/);
  assert.match(migrateSource, /runPendingMigrations/);
  assert.match(migrateSource, /BEGIN/);
  assert.match(migrateSource, /ROLLBACK/);
  const appModule = fs.readFileSync(path.join(REPO, 'server', 'src', 'app.module.ts'), 'utf8');
  assert.match(appModule, /synchronize:\s*false/);
  assert.match(appModule, /runPendingMigrations/);
});

test('конфиг updater: без URL отключён, env переопределяет, ошибки валидируются', () => {
  const root = makeTempRoot();
  const disabled = loadUpdaterConfig({ root, env: {} });
  assert.equal(disabled.configured, false);
  assert.equal(disabled.error, null);

  const enabled = loadUpdaterConfig({
    root,
    env: {
      DEV_BRAIN_UPDATER_URL: 'https://updates.example.com/feed.json',
      DEV_BRAIN_UPDATER_CHANNEL: 'beta',
      DEV_BRAIN_UPDATER_INTERVAL_MS: '5000',
    },
  });
  assert.equal(enabled.configured, true);
  assert.equal(enabled.channel, 'beta');
  assert.equal(enabled.intervalMs, 5000);

  const badUrl = loadUpdaterConfig({
    root,
    env: { DEV_BRAIN_UPDATER_URL: 'file:///etc/passwd' },
  });
  assert.equal(badUrl.configured, false);
  assert.match(badUrl.error, /http/);

  const badChannel = loadUpdaterConfig({
    root,
    env: { DEV_BRAIN_UPDATER_URL: 'https://example.com/feed.json', DEV_BRAIN_UPDATER_CHANNEL: 'nightly' },
  });
  assert.equal(badChannel.configured, false);

  fs.mkdirSync(path.join(root, '.dev-brain', 'runtime'), { recursive: true });
  fs.writeFileSync(
    path.join(root, '.dev-brain', 'runtime', 'config.json'),
    JSON.stringify({ updater: { url: 'http://127.0.0.1:9999/feed.json', channel: 'stable', checkIntervalMs: 60000 } }),
  );
  const fromFile = loadUpdaterConfig({ root, env: {} });
  assert.equal(fromFile.configured, true);
  assert.equal(fromFile.url, 'http://127.0.0.1:9999/feed.json');
  assert.equal(fromFile.intervalMs, 60000);
});

test('updater: валидное скачивание, проверка sha256 и атомарная публикация ready-релиза', async () => {
  const root = makeTempRoot();
  const { feed, manifest } = await serveRelease();
  try {
    const result = await runUpdaterCheck({
      root,
      env: { DEV_BRAIN_UPDATER_URL: `${feed.url}/feed.json`, DEV_BRAIN_UPDATER_CHANNEL: 'stable' },
    });
    assert.equal(result.ok, true);
    assert.equal(result.status, 'published');
    const releaseDir = path.join(root, '.dev-brain', 'releases', manifest.id);
    assert.equal(fs.existsSync(path.join(releaseDir, 'manifest.json')), true);
    assert.equal(fs.existsSync(path.join(releaseDir, 'server', 'main.js')), true);
    assert.equal(fs.existsSync(path.join(releaseDir, 'web', 'index.html')), true);
    const published = JSON.parse(fs.readFileSync(path.join(releaseDir, 'manifest.json'), 'utf8'));
    assert.equal(published.status, 'ready');
    assert.equal(published.source, 'remote');
    assert.equal(published.sha256, manifest.sha256);
    assert.equal(published.archiveSize, manifest.archiveSize);
    assert.equal(published.archiveUrl, `${feed.url}/archive.tar.gz`);
    assert.equal(published.channel, 'stable');
    assert.equal(published.schemaVersion, 1);
    const siblings = fs.readdirSync(path.join(root, '.dev-brain', 'releases'));
    assert.equal(siblings.some((name) => name.startsWith('.tmp-')), false);
    assert.equal(fs.existsSync(path.join(root, '.dev-brain', 'logs', 'updater.log')), true);

    // Повторная проверка не перекачивает и не ломает уже опубликованный релиз.
    const second = await runUpdaterCheck({
      root,
      env: { DEV_BRAIN_UPDATER_URL: `${feed.url}/feed.json` },
    });
    assert.equal(second.ok, true);
    assert.equal(second.status, 'already-present');
  } finally {
    await feed.close();
  }
});

test('updater: битая контрольная сумма отклоняет релиз и не оставляет ready/tmp', async () => {
  const root = makeTempRoot();
  const badSha = '0'.repeat(64);
  const { feed, manifest } = await serveRelease({ sha256: badSha });
  try {
    const result = await runUpdaterCheck({
      root,
      env: { DEV_BRAIN_UPDATER_URL: `${feed.url}/feed.json` },
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /Контрольная сумма/);
    const releasesDir = path.join(root, '.dev-brain', 'releases');
    assert.equal(fs.existsSync(path.join(releasesDir, manifest.id)), false);
    if (fs.existsSync(releasesDir)) {
      assert.equal(fs.readdirSync(releasesDir).some((name) => name.startsWith('.tmp-')), false);
    }
  } finally {
    await feed.close();
  }
});

test('updater: подпись Ed25519 — при настроенном ключе неподписанный/битый релиз отклоняется', async () => {
  const root = makeTempRoot();
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

  const { feed, archive, manifest } = await serveRelease({});
  const signature = crypto.sign(null, archive, privateKey).toString('base64');
  try {
    // Ключ настроен, подписи нет → отказ.
    const unsigned = await runUpdaterCheck({
      root,
      env: {
        DEV_BRAIN_UPDATER_URL: `${feed.url}/feed.json`,
        DEV_BRAIN_UPDATER_PUBLIC_KEY: publicKeyPem,
      },
    });
    assert.equal(unsigned.ok, false);
    assert.match(unsigned.error, /не подписан/);

    // Битый ключ/подпись.
    const verifyBad = verifyArchiveSignature(archive, { signature: 'AAAA' }, publicKeyPem);
    assert.equal(verifyBad.ok, false);
    assert.equal(fs.existsSync(path.join(root, '.dev-brain', 'releases', manifest.id)), false);

    // Валидная подпись.
    const signed = await serveRelease({ signature });
    try {
      const result = await runUpdaterCheck({
        root,
        env: {
          DEV_BRAIN_UPDATER_URL: `${signed.feed.url}/feed.json`,
          DEV_BRAIN_UPDATER_PUBLIC_KEY: publicKeyPem,
        },
      });
      assert.equal(result.ok, true);
      assert.equal(result.status, 'published');
    } finally {
      await signed.feed.close();
    }
  } finally {
    await feed.close();
  }
});

test('updater: невалидная структура, path traversal, symlink и канал/prerelease отклоняются', async () => {
  const root = makeTempRoot();
  // Нет web/index.html.
  const { feed: feed1, manifest: m1 } = await serveRelease({}, (manifest) => {
    const broken = { ...manifest, archiveUrl: '/archive.tar.gz' };
    return makeArchiveFor(broken, [], ['web/index.html']);
  });
  try {
    const result = await runUpdaterCheck({
      root,
      env: { DEV_BRAIN_UPDATER_URL: `${feed1.url}/feed.json` },
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /web\/index\.html/);
    assert.equal(fs.existsSync(path.join(root, '.dev-brain', 'releases', m1.id)), false);
  } finally {
    await feed1.close();
  }

  // id в архиве не совпадает с манифестом.
  const { feed: feed2 } = await serveRelease({}, (manifest) => {
    const inner = { ...manifest, id: 'other-id', archiveUrl: '/archive.tar.gz' };
    const server = { ...makeArchiveFor(inner), length: 0 };
    const full = baseRemoteManifest({ archiveSize: manifest.archiveSize, sha256: manifest.sha256, archiveUrl: '/archive.tar.gz', ...manifest });
    return makeArchiveFor(inner);
  });
  try {
    const result = await runUpdaterCheck({
      root,
      env: { DEV_BRAIN_UPDATER_URL: `${feed2.url}/feed.json` },
    });
    assert.equal(result.ok, false);
  } finally {
    await feed2.close();
  }

  // Path traversal.
  const escapePath = path.join(root, 'evil.txt');
  const traversal = buildTarGz([
    { name: '../evil.txt', content: 'pwned' },
    { name: 'manifest.json', content: '{}' },
  ]);
  const traversalDir = path.join(root, 'extract-traversal');
  assert.throws(() => extractTarGzSafely(traversal, traversalDir), /traversal|за пределы/i);
  assert.equal(fs.existsSync(escapePath), false);

  // Symlink.
  const symlinkArchive = buildTarGz([
    { name: 'link', content: '/etc/passwd', typeFlag: '2' },
  ]);
  assert.throws(
    () => extractTarGzSafely(symlinkArchive, path.join(root, 'extract-symlink')),
    /запрещённый тип|ссылки/i,
  );

  // Канал не совпадает.
  const { feed: feed3 } = await serveRelease({ channel: 'beta' });
  try {
    const result = await runUpdaterCheck({
      root,
      env: { DEV_BRAIN_UPDATER_URL: `${feed3.url}/feed.json`, DEV_BRAIN_UPDATER_CHANNEL: 'stable' },
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /канал/i);
  } finally {
    await feed3.close();
  }

  // Prerelease на stable запрещён, на beta допустим.
  const { feed: feed4 } = await serveRelease({ version: '1.3.0-beta.1' });
  try {
    const stableResult = await runUpdaterCheck({
      root,
      env: { DEV_BRAIN_UPDATER_URL: `${feed4.url}/feed.json`, DEV_BRAIN_UPDATER_CHANNEL: 'stable' },
    });
    assert.equal(stableResult.ok, false);
    const betaResult = await runUpdaterCheck({
      root,
      env: { DEV_BRAIN_UPDATER_URL: `${feed4.url}/feed.json`, DEV_BRAIN_UPDATER_CHANNEL: 'beta' },
    });
    assert.equal(betaResult.ok, false); // манифест в фиде имеет channel stable
    assert.match(betaResult.error, /каналу/);
  } finally {
    await feed4.close();
  }

  // Feed со списком релизов: выбирается самый новый подходящий канал и относительный URL.
  const releaseA = baseRemoteManifest({ id: 'rel-a', version: '1.2.0' });
  const archiveA = makeArchiveFor(releaseA);
  const releaseB = baseRemoteManifest({
    id: 'rel-b',
    version: '1.3.0',
    channel: 'beta',
    version: '1.3.0-beta.1',
  });
  const archiveB = makeArchiveFor(releaseB);
  const feed5 = await startFeed((req, res) => {
    if (req.url === '/feed.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          releases: [
            { ...releaseA, archiveSize: archiveA.length, sha256: crypto.createHash('sha256').update(archiveA).digest('hex') },
            { ...releaseB, archiveSize: archiveB.length, sha256: crypto.createHash('sha256').update(archiveB).digest('hex') },
          ],
        }),
      );
      return;
    }
    if (req.url === '/archive.tar.gz') {
      res.writeHead(200, { 'Content-Type': 'application/gzip' });
      res.end(archiveA);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  try {
    const result = await runUpdaterCheck({
      root,
      env: { DEV_BRAIN_UPDATER_URL: `${feed5.url}/feed.json`, DEV_BRAIN_UPDATER_CHANNEL: 'stable' },
    });
    assert.equal(result.ok, true, result.error);
    assert.equal(result.release.id, 'rel-a');
    assert.equal(result.release.archiveUrl, `${feed5.url}/archive.tar.gz`);
  } finally {
    await feed5.close();
  }
});

test('publishRemoteRelease отклоняет подмену id/версии и повтор для невалидного каталога', () => {
  const root = makeTempRoot();
  const releasesDir = path.join(root, '.dev-brain', 'releases');
  const manifest = validateRemoteManifest(
    baseRemoteManifest({
      archiveUrl: 'https://example.com/archive.tar.gz',
      archiveSize: 100,
      sha256: 'a'.repeat(64),
    }),
    { channel: 'stable' },
  );
  const archive = makeArchiveFor({ ...manifest, id: manifest.id });
  const result = publishRemoteRelease({ releasesDir, manifest, archive, releasesRoot: root });
  assert.equal(result.published, true);
  assert.equal(result.manifest.status, 'ready');
  assert.equal(result.manifest.source, 'remote');
  // Повторная публикация уже готового релиза идемпотентна.
  const again = publishRemoteRelease({ releasesDir, manifest, archive, releasesRoot: root });
  assert.equal(again.alreadyInstalled, true);

  // Несовпадение версии в архиве.
  const root2 = makeTempRoot();
  const other = validateRemoteManifest(
    baseRemoteManifest({
      id: 'rel-version-mismatch',
      version: '2.0.0',
      archiveUrl: 'https://example.com/archive.tar.gz',
      archiveSize: 100,
      sha256: 'b'.repeat(64),
    }),
    { channel: 'stable' },
  );
  const badArchive = makeArchiveFor({ ...other, version: '1.0.0' });
  assert.throws(
    () => publishRemoteRelease({ releasesDir: path.join(root2, '.dev-brain', 'releases'), manifest: other, archive: badArchive }),
    /версия/i,
  );
  assert.equal(fs.existsSync(path.join(root2, '.dev-brain', 'releases', 'rel-version-mismatch')), false);
});

function baseApplyRelease(overrides = {}) {
  return {
    id: 'next',
    version: '1.2.0',
    commit: 'abc',
    schemaVersion: 1,
    minSchemaVersion: 1,
    ...overrides,
  };
}

test('apply flow: успешное применение удалённого релиза с миграцией схемы', async () => {
  const events = [];
  let schemaVersion = 0;
  let activeHandle = { id: 'prev' };
  const outcome = await runApplyFlow({
    release: baseApplyRelease({ schemaVersion: 1, minSchemaVersion: 1 }),
    previous: baseApplyRelease({ id: 'prev', schemaVersion: 1, minSchemaVersion: 1 }),
    log: (message) => events.push(message),
    getSchemaVersion: async () => schemaVersion,
    runMigrations: async () => {
      events.push('migrate');
      schemaVersion = 1;
      return { fromVersion: 0, toVersion: 1, applied: [1] };
    },
    canRollbackSchemaTo: async () => false,
    stopBackend: async () => {
      events.push('stop');
      activeHandle = null;
    },
    spawnBackend: async (release) => {
      events.push(`spawn:${release.id}`);
      return { id: release.id };
    },
    waitHealth: async () => ({ ok: true }),
    killBackend: async () => {},
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.migrated, true);
  assert.equal(outcome.schemaTo, 1);
  assert.equal(outcome.handle.id, 'next');
  assert.equal(events.indexOf('migrate') < events.indexOf('stop'), true);
});

test('apply flow: ошибка миграции не останавливает активный backend', async () => {
  let stopCalled = false;
  const outcome = await runApplyFlow({
    release: baseApplyRelease({ schemaVersion: 2, minSchemaVersion: 2 }),
    previous: baseApplyRelease({ id: 'prev', schemaVersion: 1, minSchemaVersion: 1 }),
    getSchemaVersion: async () => 1,
    runMigrations: async () => {
      throw new Error('boom in migration');
    },
    canRollbackSchemaTo: async () => true,
    stopBackend: async () => {
      stopCalled = true;
    },
    spawnBackend: async () => ({ id: 'candidate' }),
    waitHealth: async () => ({ ok: true }),
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.migrationFailed, true);
  assert.equal(outcome.activeUntouched, true);
  assert.equal(stopCalled, false);
  assert.match(outcome.error, /Ошибка миграции БД/);
  assert.match(outcome.error, /boom in migration/);
});

test('apply flow: падение health-check кандидата откатывает backend на предыдущий релиз', async () => {
  const phases = [];
  let spawned = [];
  const outcome = await runApplyFlow({
    release: baseApplyRelease({ id: 'candidate' }),
    previous: baseApplyRelease({ id: 'prev' }),
    getSchemaVersion: async () => 1,
    onPhase: (phase) => phases.push(phase),
    stopBackend: async () => {},
    spawnBackend: async (release) => {
      spawned.push(release.id);
      return { id: release.id };
    },
    waitHealth: async (handle) => {
      if (handle.id === 'candidate') return { ok: false, error: 'health timeout' };
      return { ok: true };
    },
    killBackend: async () => {},
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.rollbackOk, true);
  assert.equal(outcome.rolledBackTo, 'prev');
  assert.equal(outcome.handle.id, 'prev');
  assert.deepEqual(spawned, ['candidate', 'prev']);
  assert.deepEqual(phases, ['rolling_back']);
  assert.match(outcome.error, /откат на prev/);
});

test('apply flow: несовместимый откат по схеме откатывает схему БД через down-миграцию', async () => {
  let schemaVersion = 1;
  const outcome = await runApplyFlow({
    release: baseApplyRelease({ id: 'breaking', schemaVersion: 2, minSchemaVersion: 2 }),
    previous: baseApplyRelease({ id: 'prev', schemaVersion: 1, minSchemaVersion: 1 }),
    getSchemaVersion: async () => schemaVersion,
    runMigrations: async () => {
      schemaVersion = 2;
      return { fromVersion: 1, toVersion: 2 };
    },
    canRollbackSchemaTo: async (target) => target === 1,
    rollbackSchemaTo: async (target) => {
      schemaVersion = target;
      return { fromVersion: 2, toVersion: target };
    },
    stopBackend: async () => {},
    spawnBackend: async (release) => ({ id: release.id }),
    waitHealth: async (handle) => {
      if (handle.id === 'breaking') return { ok: false, error: 'candidate crash' };
      return { ok: true };
    },
    killBackend: async () => {},
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.rollbackOk, true);
  assert.equal(outcome.rolledBackTo, 'prev');
  assert.equal(outcome.schemaTo, 1);
  assert.equal(schemaVersion, 1);
});

test('apply flow: несовместимый откат без down-миграции отклоняется до остановки backend', async () => {
  let stopCalled = false;
  let migrateCalled = false;
  const outcome = await runApplyFlow({
    release: baseApplyRelease({ id: 'breaking', schemaVersion: 2, minSchemaVersion: 2 }),
    previous: baseApplyRelease({ id: 'prev', schemaVersion: 1, minSchemaVersion: 1 }),
    getSchemaVersion: async () => 1,
    runMigrations: async () => {
      migrateCalled = true;
      return { fromVersion: 1, toVersion: 2 };
    },
    canRollbackSchemaTo: async () => false,
    stopBackend: async () => {
      stopCalled = true;
    },
    spawnBackend: async () => ({ id: 'candidate' }),
    waitHealth: async () => ({ ok: true }),
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.activeUntouched, true);
  assert.equal(stopCalled, false);
  assert.equal(migrateCalled, false);
  assert.match(outcome.error, /откат схемы не поддерживается/);
});

test('apply flow: даунгрейд схемы БД запрещён', async () => {
  let stopCalled = false;
  const outcome = await runApplyFlow({
    release: baseApplyRelease({ id: 'old', schemaVersion: 1, minSchemaVersion: 1 }),
    previous: baseApplyRelease({ id: 'cur', schemaVersion: 2, minSchemaVersion: 1 }),
    getSchemaVersion: async () => 2,
    stopBackend: async () => {
      stopCalled = true;
    },
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.activeUntouched, true);
  assert.equal(stopCalled, false);
  assert.match(outcome.error, /даунгрейд/);
});
