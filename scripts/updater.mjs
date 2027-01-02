import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { compareSemver, parseSemver } from './release-notes.mjs';
import {
  DEFAULT_CHANNEL,
  SUPPORTED_CHANNELS,
  isHttpUrl,
  isValidReleaseId,
  parseReleaseManifest,
  validateRemoteManifest,
} from './release-manifest.mjs';

/**
 * Внешний updater Dev Brain: проверка источника обновлений, скачивание архива
 * релиза, проверка размера/sha256/Ed25519-подписи, безопасная распаковка
 * tar.gz без path traversal/symlink и атомарная публикация в
 * .dev-brain/releases/<id>/ (manifest.json пишется последним, затем rename).
 *
 * Модуль использует только Node built-ins, поэтому покрывается unit-тестами
 * (tests/updater.test.mjs) и подключается runtime-супервизором.
 */

export const DEFAULT_UPDATER_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const DEFAULT_UPDATER_TIMEOUT_MS = 15000;
export const DEFAULT_MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
export const DEFAULT_MAX_EXTRACTED_BYTES = 1024 * 1024 * 1024;
export const DEFAULT_MAX_ARCHIVE_ENTRIES = 10000;
const MIN_CHECK_INTERVAL_MS = 1000;
const CHANNEL_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/;

function readTextFile(file) {
  return readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
}

function parsePositiveInt(value) {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

/**
 * Конфиг источника обновлений: .dev-brain/runtime/config.json (секция updater
 * или плоский объект) с переопределением через env. Без URL источник отключён.
 */
export function loadUpdaterConfig(options = {}) {
  const root = options.root || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const env = options.env || process.env;
  const configFile = options.configFile || path.join(root, '.dev-brain', 'runtime', 'config.json');
  let fileConfig = {};
  let fileError = null;
  if (existsSync(configFile)) {
    try {
      const parsed = JSON.parse(readTextFile(configFile));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        fileConfig =
          parsed.updater && typeof parsed.updater === 'object' && !Array.isArray(parsed.updater)
            ? parsed.updater
            : parsed;
      } else {
        fileError = 'конфиг должен быть JSON-объектом';
      }
    } catch (error) {
      fileError = `конфиг повреждён: ${error.message}`;
    }
  }

  const envOr = (key, fallback) => {
    const value = env[key];
    return value !== undefined && value !== null && String(value).trim() !== ''
      ? String(value).trim()
      : fallback;
  };
  const url = envOr('DEV_BRAIN_UPDATER_URL', envOr('DEV_BRAIN_UPDATER_FEED_URL', fileConfig.url || fileConfig.feedUrl || ''));
  const channel = envOr('DEV_BRAIN_UPDATER_CHANNEL', fileConfig.channel || DEFAULT_CHANNEL);
  const intervalRaw = envOr('DEV_BRAIN_UPDATER_INTERVAL_MS', fileConfig.checkIntervalMs);
  const intervalMs =
    intervalRaw === '' || intervalRaw === undefined || intervalRaw === null
      ? DEFAULT_UPDATER_CHECK_INTERVAL_MS
      : parsePositiveInt(intervalRaw);
  const timeoutRaw = envOr('DEV_BRAIN_UPDATER_TIMEOUT_MS', fileConfig.timeoutMs);
  const timeoutMs =
    timeoutRaw === '' || timeoutRaw === undefined || timeoutRaw === null
      ? DEFAULT_UPDATER_TIMEOUT_MS
      : parsePositiveInt(timeoutRaw);
  const maxArchiveRaw = fileConfig.maxArchiveBytes;
  const maxArchiveBytes =
    maxArchiveRaw === undefined || maxArchiveRaw === null
      ? DEFAULT_MAX_ARCHIVE_BYTES
      : parsePositiveInt(maxArchiveRaw);
  let publicKeyRaw = envOr('DEV_BRAIN_UPDATER_PUBLIC_KEY', fileConfig.publicKey || '');
  let publicKey = '';
  let error = fileError;

  if (!error && !url) {
    return {
      configured: false,
      url: '',
      channel,
      intervalMs: DEFAULT_UPDATER_CHECK_INTERVAL_MS,
      timeoutMs: DEFAULT_UPDATER_TIMEOUT_MS,
      publicKey: '',
      maxArchiveBytes: DEFAULT_MAX_ARCHIVE_BYTES,
      configFile,
      error: null,
    };
  }
  if (!error && !isHttpUrl(url)) {
    error = `URL источника обновлений должен быть http(s): ${JSON.stringify(url)}`;
  }
  if (!error && (!CHANNEL_RE.test(channel) || !SUPPORTED_CHANNELS.includes(channel))) {
    error = `Некорректный канал обновлений: ${JSON.stringify(channel)} (доступны: ${SUPPORTED_CHANNELS.join(', ')})`;
  }
  if (!error && (!intervalMs || intervalMs < MIN_CHECK_INTERVAL_MS)) {
    error = `checkIntervalMs должен быть целым >= ${MIN_CHECK_INTERVAL_MS} (получено ${JSON.stringify(intervalRaw)})`;
  }
  if (!error && !timeoutMs) {
    error = `timeoutMs должен быть целым > 0 (получено ${JSON.stringify(timeoutRaw)})`;
  }
  if (!error && !maxArchiveBytes) {
    error = `maxArchiveBytes должен быть целым > 0 (получено ${JSON.stringify(maxArchiveRaw)})`;
  }
  if (!error && publicKeyRaw) {
    try {
      if (!publicKeyRaw.includes('BEGIN PUBLIC KEY')) {
        const keyPath = path.resolve(root, publicKeyRaw);
        if (!existsSync(keyPath)) {
          throw new Error(`файл ключа не найден: ${publicKeyRaw}`);
        }
        publicKeyRaw = readTextFile(keyPath);
      }
      const key = createPublicKey(publicKeyRaw);
      publicKey = key.export({ type: 'spki', format: 'pem' }).toString();
    } catch (keyError) {
      error = `Некорректный publicKey для проверки подписи обновлений: ${keyError.message}`;
    }
  }

  return {
    configured: !error,
    url: error ? '' : url,
    channel,
    intervalMs: intervalMs || DEFAULT_UPDATER_CHECK_INTERVAL_MS,
    timeoutMs: timeoutMs || DEFAULT_UPDATER_TIMEOUT_MS,
    publicKey,
    maxArchiveBytes: maxArchiveBytes || DEFAULT_MAX_ARCHIVE_BYTES,
    configFile,
    error,
  };
}

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

export function appendUpdaterLog(root, entry) {
  try {
    const logsDir = path.join(root, '.dev-brain', 'logs');
    ensureDir(logsDir);
    const line = `[${new Date().toISOString()}] [updater] ${entry.level === 'error' ? '[error] ' : ''}${entry.message}`;
    appendFileSync(path.join(logsDir, 'updater.log'), `${line}\n`, 'utf8');
  } catch {
    // лог не должен ронять updater/runtime
  }
}

async function fetchWithTimeout(fetchImpl, url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
  } finally {
    clearTimeout(timer);
  }
}

function selectFeedManifest(payload, channel) {
  if (payload && typeof payload === 'object' && Array.isArray(payload.releases)) {
    let best = null;
    for (const item of payload.releases) {
      if (!item || typeof item !== 'object') continue;
      if (item.channel !== undefined && item.channel !== channel) continue;
      if (!best) {
        best = item;
        continue;
      }
      const cmp = parseSemver(item.version) && parseSemver(best.version)
        ? compareSemver(item.version, best.version)
        : 0;
      if (cmp > 0 || (cmp === 0 && Date.parse(item.builtAt || '') > Date.parse(best.builtAt || ''))) {
        best = item;
      }
    }
    if (!best) throw new Error(`В источнике обновлений нет релизов для канала "${channel}"`);
    return best;
  }
  return payload;
}

export async function fetchRemoteManifest(config, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  let response;
  try {
    response = await fetchWithTimeout(fetchImpl, config.url, config.timeoutMs);
  } catch (error) {
    const reason = error?.name === 'AbortError' ? `таймаут ${config.timeoutMs} мс` : error?.message || error;
    throw new Error(`Не удалось получить метаданные обновлений (${config.url}): ${reason}`);
  }
  if (!response.ok) {
    throw new Error(`Источник обновлений ответил HTTP ${response.status}`);
  }
  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    throw new Error(`Некорректный JSON метаданных обновлений: ${error?.message ?? error}`);
  }
  const raw = selectFeedManifest(payload, config.channel);
  if (!raw || typeof raw !== 'object') {
    throw new Error('Метаданные обновлений не являются JSON-объектом манифеста');
  }
  const resolved = { ...raw };
  if (typeof resolved.archiveUrl === 'string' && resolved.archiveUrl.trim()) {
    try {
      resolved.archiveUrl = new URL(resolved.archiveUrl.trim(), config.url).toString();
    } catch {
      // validateRemoteManifest вернёт понятную ошибку
    }
  }
  return validateRemoteManifest(resolved, { channel: config.channel });
}

export async function downloadArchive(config, manifest, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const maxBytes = Math.min(config.maxArchiveBytes, manifest.archiveSize);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(config.timeoutMs, 30000));
  let response;
  try {
    response = await fetchImpl(manifest.archiveUrl, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/octet-stream' },
    });
  } catch (error) {
    clearTimeout(timer);
    const reason = error?.name === 'AbortError' ? 'таймаут загрузки' : error?.message || error;
    throw new Error(`Не удалось скачать архив релиза ${manifest.id}: ${reason}`);
  }
  try {
    if (!response.ok) {
      throw new Error(`Скачивание архива ${manifest.id} вернуло HTTP ${response.status}`);
    }
    const contentLength = Number(response.headers?.get?.('content-length') || 0);
    if (contentLength > manifest.archiveSize || contentLength > maxBytes) {
      throw new Error(
        `Размер архива ${manifest.id} по Content-Length (${contentLength}) больше допустимого (${manifest.archiveSize})`,
      );
    }
    const chunks = [];
    let total = 0;
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > manifest.archiveSize || total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // ignore
          }
          throw new Error(
            `Архив ${manifest.id} превышает заявленный размер ${manifest.archiveSize} байт`,
          );
        }
        chunks.push(Buffer.from(value));
      }
    } else {
      const buffer = Buffer.from(await response.arrayBuffer());
      total = buffer.length;
      if (total > manifest.archiveSize || total > maxBytes) {
        throw new Error(`Архив ${manifest.id} превышает заявленный размер ${manifest.archiveSize} байт`);
      }
      chunks.push(buffer);
    }
    const archive = Buffer.concat(chunks, total);
    if (archive.length !== manifest.archiveSize) {
      throw new Error(
        `Размер архива ${manifest.id} не совпадает с manifest.archiveSize: получено ${archive.length}, ожидалось ${manifest.archiveSize}`,
      );
    }
    return archive;
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error(`Скачивание архива ${manifest.id} прервано по таймауту`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function computeSha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/**
 * Ed25519-подпись распространяется в manifest.signature (base64) и покрывает
 * сырые байты архива релиза. При настроенном publicKey неподписанный релиз
 * отклоняется.
 */
export function verifyArchiveSignature(archive, manifest, publicKeyPem) {
  if (!publicKeyPem) return { ok: true, skipped: true };
  if (!manifest.signature) {
    return { ok: false, error: 'Релиз не подписан, а проверка подписи настроена' };
  }
  try {
    const key = createPublicKey(publicKeyPem);
    const ok = cryptoVerify(null, archive, key, Buffer.from(manifest.signature, 'base64'));
    if (!ok) return { ok: false, error: 'Подпись архива релиза не прошла проверку' };
    return { ok: true, skipped: false };
  } catch (error) {
    return { ok: false, error: `Ошибка проверки подписи: ${error?.message ?? error}` };
  }
}

function parseTarOctal(buffer, offset, length) {
  const raw = buffer
    .subarray(offset, offset + length)
    .toString('ascii')
    .replace(/\0.*$/, '')
    .trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) throw new Error(`Некорректное восьмеричное поле tar: ${JSON.stringify(raw)}`);
  return parseInt(raw, 8);
}

function normalizeArchivePath(rawName) {
  if (typeof rawName !== 'string') return null;
  let name = rawName.replace(/\0.*$/, '');
  if (!name) return null;
  if (name.includes('\\') || name.includes('\0')) {
    throw new Error(`Небезопасный путь в архиве: ${JSON.stringify(rawName)}`);
  }
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
    throw new Error(`Абсолютный путь в архиве запрещён: ${JSON.stringify(rawName)}`);
  }
  const segments = name.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.some((segment) => segment === '..')) {
    throw new Error(`Path traversal в архиве запрещён: ${JSON.stringify(rawName)}`);
  }
  if (segments.length === 0) return null;
  return segments.join('/');
}

/**
 * Безопасная распаковка tar.gz: только обычные файлы и каталоги, без symlink/
 * hardlink/абсолютных путей/..; ограничения на размер распакованных данных и
 * число записей (защита от zip-бомбы).
 */
export function extractTarGzSafely(archive, destDir, options = {}) {
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_EXTRACTED_BYTES;
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ARCHIVE_ENTRIES;
  let tar;
  try {
    tar = gunzipSync(archive, { maxOutputLength: maxTotalBytes + 1024 * 1024 });
  } catch (error) {
    throw new Error(`Архив не является корректным tar.gz: ${error.message}`);
  }
  const root = path.resolve(destDir);
  ensureDir(root);
  const extractedFiles = [];
  let offset = 0;
  let totalBytes = 0;
  let entries = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    entries += 1;
    if (entries > maxEntries) {
      throw new Error(`В архиве слишком много записей (> ${maxEntries})`);
    }
    const nameField = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefixField = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const fullName = prefixField ? `${prefixField}/${nameField}` : nameField;
    const size = parseTarOctal(header, 124, 12);
    const typeFlag = String.fromCharCode(header[156] || 0x30);
    const isFile = typeFlag === '0' || typeFlag === '\0';
    const isDirectory = typeFlag === '5';
    if (!isFile && !isDirectory) {
      throw new Error(
        `Запись архива ${JSON.stringify(fullName)} имеет запрещённый тип ${JSON.stringify(typeFlag)} (символические/жёсткие ссылки и спецфайлы запрещены)`,
      );
    }
    const relative = normalizeArchivePath(fullName);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (size < 0 || dataEnd > tar.length) {
      throw new Error(`Повреждённый заголовок tar для ${JSON.stringify(fullName)}`);
    }
    if (relative) {
      const target = path.resolve(root, relative);
      if (target !== root && !target.startsWith(root + path.sep)) {
        throw new Error(`Путь архива выходит за пределы каталога распаковки: ${JSON.stringify(fullName)}`);
      }
      if (isDirectory) {
        ensureDir(target);
      } else {
        totalBytes += size;
        if (totalBytes > maxTotalBytes) {
          throw new Error(`Распакованный размер архива превышает лимит ${maxTotalBytes} байт`);
        }
        ensureDir(path.dirname(target));
        writeFileSync(target, tar.subarray(dataStart, dataEnd));
        extractedFiles.push(relative);
      }
    }
    const paddedSize = Math.ceil(size / 512) * 512;
    offset = dataStart + paddedSize;
  }
  return { files: extractedFiles, totalBytes, entries };
}

function verifyExtractedStructure(tmpDir, manifest) {
  const manifestPath = path.join(tmpDir, 'manifest.json');
  if (!existsSync(manifestPath)) throw new Error('В архиве отсутствует manifest.json');
  let inner;
  try {
    inner = JSON.parse(readTextFile(manifestPath));
  } catch (error) {
    throw new Error(`manifest.json в архиве повреждён: ${error.message}`);
  }
  const parsed = parseReleaseManifest(inner, { fallbackId: manifest.id });
  if (!parsed.ok) throw new Error(`manifest.json в архиве невалиден: ${parsed.error}`);
  if (parsed.manifest.id !== manifest.id) {
    throw new Error(
      `id релиза в архиве (${parsed.manifest.id}) не совпадает с манифестом источника (${manifest.id})`,
    );
  }
  if (parsed.manifest.version !== manifest.version) {
    throw new Error(
      `версия релиза в архиве (${parsed.manifest.version}) не совпадает с манифестом источника (${manifest.version})`,
    );
  }
  if (parsed.manifest.serverRel !== 'server' || parsed.manifest.webRel !== 'web') {
    throw new Error('Удалённый релиз должен иметь артефакты server/ и web/');
  }
  if (!existsSync(path.join(tmpDir, 'server', 'main.js'))) {
    throw new Error('В архиве отсутствует server/main.js');
  }
  if (!existsSync(path.join(tmpDir, 'web', 'index.html'))) {
    throw new Error('В архиве отсутствует web/index.html');
  }
  return parsed.manifest;
}

function buildRemoteReleaseManifest(sourceManifest, publishedManifest, extracted) {
  const manifest = {
    id: sourceManifest.id,
    version: sourceManifest.version,
    commitHash: sourceManifest.commit || extracted.commit || '',
    branch: sourceManifest.branch || extracted.branch || '',
    builtAt: sourceManifest.builtAt || extracted.builtAt || '',
    status: 'ready',
    changelog: extracted.changelog || sourceManifest.changelog || '',
    artifacts: { server: 'server', web: 'web' },
    source: 'remote',
    channel: sourceManifest.channel,
    archiveUrl: sourceManifest.archiveUrl,
    archiveSize: sourceManifest.archiveSize,
    sha256: sourceManifest.sha256,
    schemaVersion: sourceManifest.schemaVersion,
    minSchemaVersion: sourceManifest.minSchemaVersion,
  };
  if (sourceManifest.signature) manifest.signature = sourceManifest.signature;
  return manifest;
}

export function cleanupStaleUpdaterTmpDirs(releasesDir) {
  if (!existsSync(releasesDir)) return 0;
  let removed = 0;
  let entries = [];
  try {
    entries = readdirSync(releasesDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (!entry.name.startsWith('.tmp-updater-')) continue;
    try {
      rmSync(path.join(releasesDir, entry.name), { recursive: true, force: true });
      removed += 1;
    } catch {
      // ignore
    }
  }
  return removed;
}

/**
 * Атомарная публикация уже проверенного архива удалённого релиза в
 * releasesDir/<id>/ (manifest.json пишется последним, затем rename).
 */
export function publishRemoteRelease({ releasesDir, manifest, archive, releasesRoot }) {
  if (!isValidReleaseId(manifest.id)) {
    throw new Error(`Некорректный id удалённого релиза: ${JSON.stringify(manifest.id)}`);
  }
  ensureDir(releasesDir);
  cleanupStaleUpdaterTmpDirs(releasesDir);
  const finalDir = path.join(releasesDir, manifest.id);
  if (existsSync(finalDir)) {
    const existing = parseReleaseManifest(
      (() => {
        try {
          return JSON.parse(readTextFile(path.join(finalDir, 'manifest.json')));
        } catch {
          return null;
        }
      })(),
      { fallbackId: manifest.id },
    );
    if (existing.ok && existing.manifest.status === 'ready') {
      return { published: false, alreadyInstalled: true, dir: finalDir, manifest: existing.manifest };
    }
    throw new Error(`Каталог релиза ${manifest.id} уже существует и не является готовым релизом`);
  }
  const tmpDir = path.join(
    releasesDir,
    `.tmp-updater-${manifest.id}-${process.pid}-${Date.now().toString(36)}`,
  );
  mkdirSync(tmpDir, { recursive: true });
  let published = false;
  try {
    extractTarGzSafely(archive, tmpDir, {
      maxTotalBytes: Math.max(DEFAULT_MAX_EXTRACTED_BYTES, archive.length * 8),
    });
    const extracted = verifyExtractedStructure(tmpDir, manifest);
    const canonical = buildRemoteReleaseManifest(manifest, manifest, extracted);
    // Манифест пишется последним перед атомарным rename.
    writeFileSync(
      path.join(tmpDir, 'manifest.json'),
      `${JSON.stringify(canonical, null, 2)}\n`,
      'utf8',
    );
    try {
      renameSync(tmpDir, finalDir);
      published = true;
    } catch (error) {
      throw new Error(`Не удалось атомарно опубликовать релиз ${manifest.id}: ${error.message}`);
    }
    return { published: true, alreadyInstalled: false, dir: finalDir, manifest: canonical };
  } catch (error) {
    if (!published) {
      try {
        rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
    throw error;
  }
}

/**
 * Полный цикл внешней проверки: метаданные → скачивание → проверка размера,
 * sha256 и подписи → безопасная распаковка → атомарная публикация.
 * Возвращает результат и никогда не бросает исключение (ошибка пишется в лог).
 */
export async function runUpdaterCheck(options = {}) {
  const root =
    options.root || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const config = options.config || loadUpdaterConfig({ root, env: options.env });
  const releasesDir = options.releasesDir || path.join(root, '.dev-brain', 'releases');
  const log = (level, message) => {
    appendUpdaterLog(root, { level, message });
    options.onLog?.(message, level);
  };
  const startedAt = new Date().toISOString();
  if (!config.configured) {
    if (config.error) {
      log('error', `Проверка обновлений не выполнена: ${config.error}`);
      return { ok: false, configured: false, startedAt, finishedAt: new Date().toISOString(), error: config.error };
    }
    return {
      ok: true,
      skipped: true,
      configured: false,
      startedAt,
      finishedAt: new Date().toISOString(),
      error: null,
    };
  }
  try {
    log('info', `Проверка обновлений: ${config.url} (канал ${config.channel})`);
    const manifest = await fetchRemoteManifest(config, options);
    const existingReady = existsSync(path.join(releasesDir, manifest.id, 'manifest.json'));
    if (existingReady) {
      log('info', `Релиз ${manifest.id} уже опубликован локально — пропускаю скачивание`);
      return {
        ok: true,
        configured: true,
        status: 'already-present',
        release: manifest,
        startedAt,
        finishedAt: new Date().toISOString(),
        error: null,
      };
    }
    const archive = await downloadArchive(config, manifest, options);
    const sha256 = computeSha256(archive);
    if (sha256 !== manifest.sha256) {
      throw new Error(
        `Контрольная сумма архива ${manifest.id} не совпадает: получено ${sha256}, ожидалось ${manifest.sha256}`,
      );
    }
    const signature = verifyArchiveSignature(archive, manifest, config.publicKey);
    if (!signature.ok) throw new Error(signature.error);
    const published = publishRemoteRelease({ releasesDir, manifest, archive, releasesRoot: root });
    log('info', `Релиз ${manifest.id} (${manifest.version}) успешно опубликован как ready`);
    return {
      ok: true,
      configured: true,
      status: published.alreadyInstalled ? 'already-present' : 'published',
      release: published.manifest,
      startedAt,
      finishedAt: new Date().toISOString(),
      error: null,
    };
  } catch (error) {
    const message = error?.message ?? String(error);
    log('error', `Ошибка проверки обновлений: ${message}`);
    return {
      ok: false,
      configured: true,
      startedAt,
      finishedAt: new Date().toISOString(),
      error: message,
    };
  }
}

function printHelp() {
  console.log(
    [
      'Внешний updater Dev Brain',
      '',
      'Использование:',
      '  node scripts/updater.mjs check     проверить источник, скачать и опубликовать релиз',
      '  node scripts/updater.mjs --help    эта справка',
      '',
      'Конфиг: .dev-brain/runtime/config.json (url/feedUrl, channel, checkIntervalMs, timeoutMs, publicKey)',
      'или env: DEV_BRAIN_UPDATER_URL, DEV_BRAIN_UPDATER_CHANNEL, DEV_BRAIN_UPDATER_INTERVAL_MS,',
      'DEV_BRAIN_UPDATER_TIMEOUT_MS, DEV_BRAIN_UPDATER_PUBLIC_KEY.',
      'Без настроенного URL внешняя проверка отключена.',
    ].join('\n'),
  );
}

async function cli(argv) {
  if (argv.includes('--help') || argv.includes('-h') || argv.length === 0) {
    printHelp();
    return 0;
  }
  if (!argv.includes('check')) {
    console.error(`[updater] Неизвестный аргумент: ${argv.join(' ')}`);
    printHelp();
    return 1;
  }
  const result = await runUpdaterCheck({});
  console.log(JSON.stringify(result, null, 2));
  if (!result.configured && !result.skipped && result.error) return 1;
  if (result.ok) return 0;
  return 1;
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  cli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(`[updater] Критическая ошибка: ${error?.stack || error}`);
      process.exitCode = 1;
    });
}
