import { parseSemver } from './release-notes.mjs';

/**
 * Чистые правила формата манифеста релиза, совместимости схемы БД и
 * выбора канала обновлений. Используются scripts/release.mjs,
 * scripts/runtime.mjs, scripts/updater.mjs и unit-тестами.
 */

export const DEFAULT_CHANNEL = 'stable';
export const SUPPORTED_CHANNELS = ['stable', 'beta'];
const CHANNEL_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const RELEASE_SOURCES = ['local', 'remote'];

export function isValidReleaseId(id) {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    id !== '.' &&
    id !== '..' &&
    !id.includes('/') &&
    !id.includes('\\') &&
    !id.startsWith('.tmp-')
  );
}

export function isHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function normalizeSchemaVersionField(value, fallback) {
  if (value === undefined || value === null) return { ok: true, value: fallback };
  if (!Number.isInteger(value) || value < 1) {
    return { ok: false, error: `должно быть целым числом >= 1 (получено ${JSON.stringify(value)})` };
  }
  return { ok: true, value };
}

/**
 * Разбирает и нормализует manifest.json. Старые манифесты без новых полей
 * остаются валидными: source/channel/schemaVersion/minSchemaVersion получают
 * значения по умолчанию (local/stable/1/1).
 */
export function parseReleaseManifest(raw, options = {}) {
  const fallbackId = typeof options.fallbackId === 'string' ? options.fallbackId : '';
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'manifest.json имеет неверный формат' };
  }
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : fallbackId;
  if (!isValidReleaseId(id)) {
    return { ok: false, error: 'некорректный id релиза в manifest.json' };
  }
  const source = raw.source === undefined || raw.source === null ? 'local' : raw.source;
  if (typeof source !== 'string' || !RELEASE_SOURCES.includes(source)) {
    return {
      ok: false,
      error: `некорректный source ${JSON.stringify(raw.source)} (ожидается local или remote)`,
    };
  }
  const channel =
    raw.channel === undefined || raw.channel === null ? DEFAULT_CHANNEL : raw.channel;
  if (typeof channel !== 'string' || !CHANNEL_RE.test(channel)) {
    return { ok: false, error: `некорректный channel ${JSON.stringify(raw.channel)}` };
  }
  const schemaVersionField = normalizeSchemaVersionField(raw.schemaVersion, 1);
  if (!schemaVersionField.ok) {
    return { ok: false, error: `schemaVersion: ${schemaVersionField.error}` };
  }
  const minSchemaVersionField = normalizeSchemaVersionField(raw.minSchemaVersion, 1);
  if (!minSchemaVersionField.ok) {
    return { ok: false, error: `minSchemaVersion: ${minSchemaVersionField.error}` };
  }
  const schemaVersion = schemaVersionField.value;
  const minSchemaVersion = minSchemaVersionField.value;
  if (minSchemaVersion > schemaVersion) {
    return {
      ok: false,
      error: `minSchemaVersion (${minSchemaVersion}) больше schemaVersion (${schemaVersion})`,
    };
  }

  let archiveUrl = '';
  if (raw.archiveUrl !== undefined && raw.archiveUrl !== null && raw.archiveUrl !== '') {
    if (typeof raw.archiveUrl !== 'string' || !isHttpUrl(raw.archiveUrl)) {
      return { ok: false, error: 'archiveUrl должен быть http(s)-URL' };
    }
    archiveUrl = raw.archiveUrl.trim();
  }
  let archiveSize = 0;
  if (raw.archiveSize !== undefined && raw.archiveSize !== null) {
    if (!Number.isInteger(raw.archiveSize) || raw.archiveSize <= 0) {
      return { ok: false, error: 'archiveSize должен быть целым числом > 0' };
    }
    archiveSize = raw.archiveSize;
  }
  let sha256 = '';
  if (raw.sha256 !== undefined && raw.sha256 !== null && raw.sha256 !== '') {
    if (typeof raw.sha256 !== 'string' || !SHA256_RE.test(raw.sha256.trim().toLowerCase())) {
      return { ok: false, error: 'sha256 должен быть hex-строкой из 64 символов' };
    }
    sha256 = raw.sha256.trim().toLowerCase();
  }
  let signature = '';
  if (raw.signature !== undefined && raw.signature !== null && raw.signature !== '') {
    if (typeof raw.signature !== 'string') {
      return { ok: false, error: 'signature должен быть строкой (base64)' };
    }
    signature = raw.signature.trim();
  }

  const artifacts =
    raw.artifacts && typeof raw.artifacts === 'object' && !Array.isArray(raw.artifacts)
      ? raw.artifacts
      : {};
  const serverRel =
    typeof artifacts.server === 'string' && artifacts.server.trim()
      ? artifacts.server.trim()
      : 'server';
  const webRel =
    typeof artifacts.web === 'string' && artifacts.web.trim() ? artifacts.web.trim() : 'web';
  const commit =
    typeof raw.commitHash === 'string'
      ? raw.commitHash
      : typeof raw.commit === 'string'
        ? raw.commit
        : '';
  const version =
    typeof raw.version === 'string' && raw.version.trim() ? raw.version.trim() : '';
  const changelog =
    typeof raw.changelog === 'string' && raw.changelog.trim() ? raw.changelog : '';

  return {
    ok: true,
    manifest: {
      id,
      version,
      channel,
      source,
      commit,
      branch: typeof raw.branch === 'string' ? raw.branch : '',
      builtAt: typeof raw.builtAt === 'string' ? raw.builtAt : '',
      status: raw.status,
      changelog,
      serverRel,
      webRel,
      archiveUrl,
      archiveSize,
      sha256,
      signature,
      schemaVersion,
      minSchemaVersion,
    },
  };
}

/** Собирает локальный manifest.json (используется scripts/release.mjs). */
export function buildLocalReleaseManifest(input) {
  const manifest = {
    id: input.id,
    version: input.version,
    commitHash: input.commitHash,
    branch: input.branch,
    builtAt: input.builtAt,
    status: 'ready',
    changelog: input.changelog,
    artifacts: {
      server: 'server',
      web: 'web',
    },
    source: 'local',
    channel: input.channel || DEFAULT_CHANNEL,
    schemaVersion: input.schemaVersion,
    minSchemaVersion: input.minSchemaVersion,
  };
  return manifest;
}

/**
 * Проверяет удалённый манифест (из feed) для конкретного канала.
 * Возвращает нормализованный манифест с абсолютным archiveUrl.
 */
export function validateRemoteManifest(raw, options = {}) {
  const parsed = parseReleaseManifest(raw, options);
  if (!parsed.ok) throw new Error(`Некорректный манифест удалённого релиза: ${parsed.error}`);
  const manifest = parsed.manifest;
  if (manifest.source !== 'remote') {
    throw new Error(
      `Удалённый релиз должен иметь source: "remote" (получено ${JSON.stringify(manifest.source)})`,
    );
  }
  const semver = parseSemver(manifest.version);
  if (!semver) throw new Error(`Некорректная semver-версия удалённого релиза: ${JSON.stringify(manifest.version)}`);
  const channel = options.channel || DEFAULT_CHANNEL;
  if (manifest.channel !== channel) {
    throw new Error(
      `Релиз ${manifest.id} относится к каналу "${manifest.channel}", а настроен канал "${channel}"`,
    );
  }
  if (channel !== 'beta' && semver.prerelease.length > 0) {
    throw new Error(
      `Prerelease-версия ${manifest.version} не допускается в канале "${channel}" (только beta)`,
    );
  }
  if (!manifest.archiveUrl) {
    throw new Error('В манифесте удалённого релиза отсутствует archiveUrl');
  }
  if (!isHttpUrl(manifest.archiveUrl)) {
    throw new Error(`archiveUrl должен быть http(s)-URL: ${manifest.archiveUrl}`);
  }
  if (!manifest.archiveSize) {
    throw new Error('В манифесте удалённого релиза отсутствует archiveSize');
  }
  if (!manifest.sha256) {
    throw new Error('В манифесте удалённого релиза отсутствует sha256');
  }
  if (!manifest.builtAt || Number.isNaN(Date.parse(manifest.builtAt))) {
    throw new Error('В манифесте удалённого релиза отсутствует корректный builtAt');
  }
  return manifest;
}

export function compareReleasesDesc(a, b) {
  const ta = Date.parse(a.builtAt || '');
  const tb = Date.parse(b.builtAt || '');
  const va = Number.isNaN(ta) ? 0 : ta;
  const vb = Number.isNaN(tb) ? 0 : tb;
  if (va !== vb) return vb - va;
  return String(b.id).localeCompare(String(a.id));
}

function schemaBounds(release) {
  const min =
    Number.isInteger(release?.minSchemaVersion) && release.minSchemaVersion >= 1
      ? release.minSchemaVersion
      : 1;
  const max =
    Number.isInteger(release?.schemaVersion) && release.schemaVersion >= 1
      ? release.schemaVersion
      : 1;
  return { min, max };
}

/**
 * Совместим ли релиз с текущей версией схемы БД: код релиза рассчитан на
 * схему в диапазоне [minSchemaVersion, schemaVersion].
 */
export function isReleaseCompatibleWithSchema(release, currentSchemaVersion) {
  if (!Number.isInteger(currentSchemaVersion) || currentSchemaVersion < 0) return false;
  const { min, max } = schemaBounds(release);
  return currentSchemaVersion >= min && currentSchemaVersion <= max;
}

/**
 * Проверка перед apply: можно ли применять релиз к текущей схеме БД.
 *  - schemaVersion релиза меньше текущей схемы → даунгрейд схемы запрещён;
 *  - minSchemaVersion > schemaVersion → некорректный манифест;
 *  - если релиз поднимает схему, а предыдущий активный релиз с новой схемой
 *    несовместим, нужен обратимый откат схемы (down-миграции целевого релиза),
 *    иначе применение отклоняется до остановки активного backend.
 */
export function evaluateApplySchema({
  release,
  currentSchemaVersion,
  previousRelease = null,
  canRollbackSchemaTo = false,
}) {
  const target = schemaBounds(release);
  const current = Number.isInteger(currentSchemaVersion) ? currentSchemaVersion : 0;
  if (target.max < target.min) {
    return { ok: false, error: `Некорректный манифест релиза ${release.id}: minSchemaVersion > schemaVersion` };
  }
  if (target.max < current) {
    return {
      ok: false,
      error:
        `Релиз ${release.id} рассчитан на схему БД не выше версии ${target.max}, ` +
        `а текущая схема — ${current}; даунгрейд схемы БД не поддерживается`,
    };
  }
  const needsMigration = target.max > current;
  if (!needsMigration) {
    if (current < target.min) {
      return {
        ok: false,
        error: `Релиз ${release.id} требует схему БД не ниже ${target.min}, текущая схема — ${current}`,
      };
    }
    return { ok: true, needsMigration: false, fromVersion: current, toVersion: target.max };
  }
  if (previousRelease && !isReleaseCompatibleWithSchema(previousRelease, target.max)) {
    if (!canRollbackSchemaTo) {
      return {
        ok: false,
        error:
          `Релиз ${release.id} обновляет схему БД до версии ${target.max}, что несовместимо ` +
          `с текущим релизом ${previousRelease.id}; откат схемы не поддерживается — применение отклонено`,
      };
    }
  }
  return { ok: true, needsMigration: true, fromVersion: current, toVersion: target.max };
}

/** Можно ли в принципе применить релиз к текущей схеме (с учётом будущей миграции). */
export function isReleaseApplicableToSchema(release, currentSchemaVersion) {
  return evaluateApplySchema({
    release,
    currentSchemaVersion,
    previousRelease: null,
    canRollbackSchemaTo: true,
  }).ok;
}

/** Проверка возможности отката backend на предыдущий релиз при текущей схеме. */
export function evaluateRollbackSchema(previousRelease, currentSchemaVersion) {
  if (!previousRelease) return { ok: true, reason: '' };
  if (isReleaseCompatibleWithSchema(previousRelease, currentSchemaVersion)) {
    return { ok: true, reason: '' };
  }
  const { min, max } = schemaBounds(previousRelease);
  return {
    ok: false,
    reason:
      `схема БД версии ${currentSchemaVersion} несовместима с релизом ${previousRelease.id} ` +
      `(поддерживает ${min}..${max})`,
  };
}
