import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { compareSemver, normalizeSemver, parseSemver } from './release-notes.mjs';
import {
  compareReleasesDesc,
  evaluateApplySchema,
  isReleaseApplicableToSchema,
  isReleaseCompatibleWithSchema,
  isValidReleaseId,
  parseReleaseManifest,
} from './release-manifest.mjs';
import { runApplyFlow } from './runtime-apply.mjs';
import { loadUpdaterConfig, runUpdaterCheck } from './updater.mjs';

/**
 * Runtime-супервизор Dev Brain.
 *
 * Держит стабильный gateway на WEB_PORT (5173): раздаёт WebUI активного релиза
 * из .dev-brain/releases/<id>/ и проксирует /api, /socket.io, /ws на backend.
 * Backend — отдельный процесс node <release>/server/main.js; при apply супервизор
 * перезапускает его с health-check и откатом на предыдущий активный релиз.
 */

// root — каталог неизменяемых ресурсов приложения (в репозитории это корень проекта,
// в установленном desktop-приложении — resource-каталог Tauri).
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// stateRoot — каталог изменяемого состояния (релизы, runtime, логи, конфиг, данные).
// В репозитории совпадает с root; в установленном приложении задаётся DEV_BRAIN_HOME
// (например %LOCALAPPDATA%\Dev Brain).
const homeEnv = (process.env.DEV_BRAIN_HOME || '').trim();
const stateRoot = homeEnv ? path.resolve(homeEnv) : root;
// Модули релиза/супервизора должны находить зависимости из node_modules ресурсов,
// даже если релиз лежит в пользовательском каталоге (DEV_BRAIN_HOME).
const extraModulePaths = [
  path.join(root, 'node_modules'),
  path.join(root, 'server', 'node_modules'),
].filter((dir) => existsSync(dir));
if (extraModulePaths.length > 0) {
  const current = process.env.NODE_PATH ? process.env.NODE_PATH.split(path.delimiter).filter(Boolean) : [];
  const merged = [...new Set([...extraModulePaths, ...current])];
  process.env.NODE_PATH = merged.join(path.delimiter);
  if (typeof Module._initPaths === 'function') Module._initPaths();
}
const devBrainDir = path.join(stateRoot, '.dev-brain');
const releasesDir = path.join(devBrainDir, 'releases');
const releaseNotesDir = path.join(root, 'release-notes');
const runtimeDir = path.join(devBrainDir, 'runtime');
const logsDir = path.join(devBrainDir, 'logs');
const activeFile = path.join(runtimeDir, 'active.json');
const statusFile = path.join(runtimeDir, 'status.json');
const enabledFile = path.join(runtimeDir, 'enabled');
const runtimeConfigFile = path.join(runtimeDir, 'config.json');
const runtimeLogFile = path.join(logsDir, 'runtime.log');

const PHASE = {
  idle: 'idle',
  starting: 'starting',
  applying: 'applying',
  rollingBack: 'rolling_back',
  failed: 'failed',
};

function ensureDirs() {
  mkdirSync(runtimeDir, { recursive: true });
  mkdirSync(logsDir, { recursive: true });
}

function log(message, level = 'info') {
  const line = `[${new Date().toISOString()}] [runtime] [${level}] ${message}`;
  try {
    ensureDirs();
    appendFileSync(runtimeLogFile, `${line}\n`, 'utf8');
  } catch {
    // лог не должен ронять супервизор
  }
  const out = level === 'error' ? console.error : console.log;
  out(`[runtime] ${message}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readTextFile(file) {
  return readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
}

function readJsonFile(file) {
  try {
    if (!existsSync(file)) return null;
    return JSON.parse(readTextFile(file));
  } catch {
    return null;
  }
}

function readReleaseNoteMarkdown(version) {
  const normalized = normalizeSemver(version);
  if (!normalized || !parseSemver(normalized)) return '';
  const file = path.join(releaseNotesDir, `${normalized}.md`);
  try {
    if (!existsSync(file)) return '';
    return readTextFile(file);
  } catch {
    return '';
  }
}

/**
 * История релизов для UI: читает release-notes/*.md (редактируемые вручную)
 * при каждом запросе, поэтому правки видны в About без пересборки/рестарта.
 * Отсортирована от старых версий к новым.
 */
function readReleaseNotesHistory() {
  if (!existsSync(releaseNotesDir)) return [];
  let entries = [];
  try {
    entries = readdirSync(releaseNotesDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const releases = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
    const version = normalizeSemver(entry.name.slice(0, -'.md'.length));
    if (!parseSemver(version)) continue;
    let markdown = '';
    try {
      markdown = readTextFile(path.join(releaseNotesDir, entry.name));
    } catch {
      continue;
    }
    const sidecar = readJsonFile(path.join(releaseNotesDir, `${version}.json`));
    let date = typeof sidecar?.date === 'string' ? sidecar.date.trim() : '';
    if (!date) {
      const headingMatch = /^#\s+.*?[—–-]\s*(\d{4}-\d{2}-\d{2})\s*$/m.exec(markdown);
      if (headingMatch) date = headingMatch[1];
    }
    if (!date) {
      try {
        date = statSync(path.join(releaseNotesDir, entry.name)).mtime.toISOString().slice(0, 10);
      } catch {
        date = '';
      }
    }
    releases.push({
      version,
      date,
      tag: typeof sidecar?.tag === 'string' && sidecar.tag.trim() ? sidecar.tag.trim() : `v${version}`,
      markdown,
      repositoryUrl:
        typeof sidecar?.repositoryUrl === 'string' ? sidecar.repositoryUrl.trim() : '',
    });
  }
  releases.sort((a, b) => compareSemver(a.version, b.version));
  return releases;
}

function writeJsonAtomic(file, data) {
  ensureDirs();
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, payload, 'utf8');
    try {
      renameSync(tmp, file);
    } catch {
      writeFileSync(file, payload, 'utf8');
      rmSync(tmp, { force: true });
    }
  } catch (error) {
    log(`Не удалось записать ${path.relative(root, file)}: ${error.message}`, 'error');
  }
}

function readEnvFile(file) {
  const result = {};
  if (!existsSync(file)) return result;
  let content = '';
  try {
    content = readTextFile(file);
  } catch {
    return result;
  }
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[match[1]] = value;
  }
  return result;
}

const fileEnv = readEnvFile(path.join(stateRoot, '.env'));
const desktopMode = (process.env.DEV_BRAIN_DESKTOP || fileEnv.DEV_BRAIN_DESKTOP || '').trim() === '1';
let desktopConfig = null;

function ensureDesktopConfig() {
  if (!desktopMode) return null;
  if (desktopConfig) return desktopConfig;
  const configFile = path.join(stateRoot, 'config.json');
  let config = {};
  if (existsSync(configFile)) {
    try {
      const parsed = JSON.parse(readTextFile(configFile));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) config = parsed;
    } catch {
      config = {};
    }
  }
  let changed = false;
  if (typeof config.jwtSecret !== 'string' || config.jwtSecret.trim().length < 32) {
    config.jwtSecret = randomBytes(48).toString('hex');
    changed = true;
  }
  if (typeof config.createdAt !== 'string') {
    config.createdAt = new Date().toISOString();
    changed = true;
  }
  if (changed) {
    try {
      mkdirSync(stateRoot, { recursive: true });
      writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
    } catch (error) {
      log(`Не удалось записать конфиг ${configFile}: ${error.message}`, 'error');
    }
  }
  desktopConfig = config;
  return config;
}

function seedBundledState() {
  // В установленном приложении ресурсы только для чтения: копируем встроенный
  // стартовый релиз и пресеты данных в пользовательский каталог состояния.
  if (stateRoot === root) return;
  const bundledReleases = path.join(root, 'releases');
  if (existsSync(bundledReleases) && existsSync(path.resolve(bundledReleases)) && bundledReleases !== releasesDir) {
    try {
      mkdirSync(releasesDir, { recursive: true });
      for (const entry of readdirSync(bundledReleases, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const target = path.join(releasesDir, entry.name);
        if (existsSync(target)) continue;
        cpSync(path.join(bundledReleases, entry.name), target, { recursive: true });
        log(`Скопирован встроенный релиз ${entry.name} в пользовательский каталог`);
      }
    } catch (error) {
      log(`Не удалось скопировать встроенные релизы: ${error.message}`, 'error');
    }
  }
  const bundledData = path.join(root, 'data');
  if (existsSync(bundledData)) {
    try {
      mkdirSync(dataDir, { recursive: true });
      for (const entry of readdirSync(bundledData, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const target = path.join(dataDir, entry.name);
        if (!existsSync(target)) copyFileSync(path.join(bundledData, entry.name), target);
      }
    } catch (error) {
      log(`Не удалось скопировать стартовые данные: ${error.message}`, 'error');
    }
  }
}

function envValue(key, fallback = '') {
  const fromProcess = process.env[key];
  if (fromProcess !== undefined && fromProcess !== null && String(fromProcess).trim() !== '') {
    return String(fromProcess).trim();
  }
  const fromFile = fileEnv[key];
  if (fromFile !== undefined && fromFile !== null && String(fromFile).trim() !== '') {
    return String(fromFile).trim();
  }
  return fallback;
}

const apiPort = Number(envValue('API_PORT', '3001'));
const webPort = Number(envValue('WEB_PORT', '5173'));
const healthTimeoutMs = Number(envValue('RUNTIME_HEALTH_TIMEOUT_MS', '45000'));
const configuredDataDir = envValue('DATA_DIR', '');
const dataDir = configuredDataDir
  ? path.resolve(stateRoot, configuredDataDir)
  : path.join(stateRoot, 'data');

if (!Number.isInteger(apiPort) || apiPort <= 0 || apiPort > 65535) {
  console.error(`[runtime] Некорректный API_PORT: ${apiPort}`);
  process.exit(1);
}
if (!Number.isInteger(webPort) || webPort <= 0 || webPort > 65535) {
  console.error(`[runtime] Некорректный WEB_PORT: ${webPort}`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Релизы
// ---------------------------------------------------------------------------

function inspectRelease(id) {
  if (!isValidReleaseId(id)) return null;
  const dir = path.join(releasesDir, id);
  if (!existsSync(dir)) return null;
  try {
    if (!statSync(dir).isDirectory()) return null;
  } catch {
    return null;
  }
  const base = {
    id,
    dir,
    ready: false,
    reason: '',
    manifest: null,
    commit: '',
    branch: '',
    builtAt: '',
    version: '',
    changelog: '',
    source: 'local',
    channel: 'stable',
    schemaVersion: 1,
    minSchemaVersion: 1,
    archiveUrl: '',
    archiveSize: 0,
    sha256: '',
    signature: '',
  };
  const manifestPath = path.join(dir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    return { ...base, reason: 'нет manifest.json' };
  }
  let rawManifest;
  try {
    rawManifest = JSON.parse(readTextFile(manifestPath));
  } catch (error) {
    return { ...base, reason: `manifest.json повреждён (${error.message})` };
  }
  const parsed = parseReleaseManifest(rawManifest, { fallbackId: id });
  if (!parsed.ok) {
    return { ...base, reason: `manifest.json невалиден: ${parsed.error}` };
  }
  const manifest = parsed.manifest;
  const releaseId = manifest.id;
  const serverRel = manifest.serverRel;
  const webRel = manifest.webRel;
  const entry = path.resolve(dir, serverRel, 'main.js');
  const version = manifest.version;
  const freshNotes = version ? readReleaseNoteMarkdown(version) : '';
  const changelog = freshNotes.trim() ? freshNotes : manifest.changelog;
  const info = {
    id: releaseId,
    dir,
    manifest: rawManifest,
    commit: manifest.commit,
    branch: manifest.branch,
    builtAt: manifest.builtAt,
    version,
    changelog,
    serverRel,
    webRel,
    entry,
    source: manifest.source,
    channel: manifest.channel,
    schemaVersion: manifest.schemaVersion,
    minSchemaVersion: manifest.minSchemaVersion,
    archiveUrl: manifest.archiveUrl,
    archiveSize: manifest.archiveSize,
    sha256: manifest.sha256,
    signature: manifest.signature,
    ready: false,
    reason: '',
  };
  if (manifest.status !== 'ready') {
    return { ...info, reason: `статус ${JSON.stringify(manifest.status)} вместо "ready"` };
  }
  if (!existsSync(entry)) {
    return { ...info, reason: `нет ${path.posix.join(serverRel, 'main.js')}` };
  }
  info.ready = true;
  return info;
}

function scanReadyReleases() {
  if (!existsSync(releasesDir)) return [];
  let entries = [];
  try {
    entries = readdirSync(releasesDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const ready = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const info = inspectRelease(entry.name);
    if (info?.ready) ready.push(info);
  }
  ready.sort(compareReleasesDesc);
  return ready;
}

function toPublicRelease(info) {
  const release = {
    id: info.id,
    commit: info.commit,
    builtAt: info.builtAt,
    branch: info.branch,
  };
  if (typeof info.version === 'string' && info.version.trim()) {
    release.version = info.version;
  }
  if (typeof info.changelog === 'string' && info.changelog.trim()) {
    release.changelog = info.changelog;
  }
  if (info.channel) release.channel = info.channel;
  if (info.source) release.source = info.source;
  if (Number.isInteger(info.schemaVersion)) release.schemaVersion = info.schemaVersion;
  if (Number.isInteger(info.minSchemaVersion)) release.minSchemaVersion = info.minSchemaVersion;
  return release;
}

// ---------------------------------------------------------------------------
// Состояние
// ---------------------------------------------------------------------------

let activeRelease = null;
let availableCache = [];
let phase = PHASE.starting;
let errorMessage = null;
let lastApply = null;
let reloadRequired = false;
let targetRelease = null;
let applying = false;
let shuttingDown = false;
let gatewayServer = null;
let scanTimer = null;
let restartTimer = null;
let crashBackoffMs = 1000;
let activeBackend = null;
let knownSchemaVersion = null;
let updaterConfig = loadUpdaterConfig({ root: stateRoot });
let updaterTimer = null;
let updaterCheckPromise = null;
let updaterState = buildUpdaterState();
const allHandles = new Set();

function buildUpdaterState() {
  return {
    configured: Boolean(updaterConfig?.configured),
    enabled: Boolean(updaterConfig?.configured),
    channel: updaterConfig?.channel || 'stable',
    checking: Boolean(updaterCheckPromise),
    lastCheckAt: null,
    lastResult: null,
    lastError: updaterConfig?.error || null,
    nextCheckAt: null,
  };
}

function effectiveSchemaVersion() {
  if (Number.isInteger(knownSchemaVersion)) return knownSchemaVersion;
  if (activeRelease && Number.isInteger(activeRelease.schemaVersion)) return activeRelease.schemaVersion;
  return 1;
}

let backendLock = Promise.resolve();
function withBackendLock(fn) {
  const run = backendLock.then(fn, fn);
  backendLock = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function refreshReleases() {
  const ready = scanReadyReleases();
  const schemaVersion = effectiveSchemaVersion();
  const next = ready
    .filter((release) => !activeRelease || release.id !== activeRelease.id)
    .filter((release) => isReleaseApplicableToSchema(release, schemaVersion))
    .map(toPublicRelease);
  const prevJson = JSON.stringify(availableCache);
  const nextJson = JSON.stringify(next);
  availableCache = next;
  return prevJson !== nextJson;
}

function buildStatus() {
  return {
    runtime: true,
    phase,
    active: activeRelease ? toPublicRelease(activeRelease) : null,
    available: availableCache,
    error: errorMessage,
    lastApply,
    reloadRequired,
    target: targetRelease ? toPublicRelease(targetRelease) : null,
    updater: { ...updaterState },
    updatedAt: new Date().toISOString(),
  };
}

function persistStatus() {
  writeJsonAtomic(statusFile, buildStatus());
}

function persistActive() {
  if (!activeRelease) return;
  writeJsonAtomic(activeFile, {
    releaseId: activeRelease.id,
    commit: activeRelease.commit,
    updatedAt: new Date().toISOString(),
  });
}

function writeEnabledMarker() {
  writeJsonAtomic(enabledFile, {
    enabled: true,
    pid: process.pid,
    startedAt: new Date().toISOString(),
    webPort,
    apiPort,
  });
}

function removeEnabledMarker() {
  try {
    rmSync(enabledFile, { force: true });
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// Backend-процесс
// ---------------------------------------------------------------------------

function childEnv() {
  const env = {
    ...fileEnv,
    ...process.env,
    NODE_ENV: 'production',
    DEV_BRAIN_STATIC_WEB: '0',
    API_PORT: String(apiPort),
    WEB_PORT: String(webPort),
    DATA_DIR: dataDir,
    DEV_BRAIN_ROOT: root,
  };
  if (stateRoot !== root) env.DEV_BRAIN_HOME = stateRoot;
  const resourceNodeModules = [path.join(root, 'node_modules'), path.join(root, 'server', 'node_modules')].filter(
    (dir) => existsSync(dir),
  );
  if (resourceNodeModules.length > 0) {
    const current = env.NODE_PATH ? String(env.NODE_PATH) : '';
    const parts = current ? [...resourceNodeModules, current] : resourceNodeModules;
    env.NODE_PATH = parts.join(path.delimiter);
  }
  if (desktopMode) {
    const config = ensureDesktopConfig();
    env.DEV_BRAIN_DESKTOP = '1';
    env.DB_DRIVER = env.DB_DRIVER || 'sqlite';
    env.API_HOST = '127.0.0.1';
    env.JWT_SECRET = config?.jwtSecret || env.JWT_SECRET;
  }
  return env;
}

function spawnBackend(release) {
  const child = spawn(process.execPath, [release.entry], {
    cwd: root,
    env: childEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const handle = {
    child,
    release,
    stopping: false,
    supervised: false,
    exited: false,
    exitCode: null,
    exitSignal: null,
    tail: [],
  };
  allHandles.add(handle);

  const capture = (chunk, stream) => {
    const text = chunk.toString();
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (!line) continue;
      handle.tail.push(line);
      if (handle.tail.length > 20) handle.tail.shift();
      const out = stream === 'stderr' ? console.error : console.log;
      out(`[backend ${release.id}] ${line}`);
    }
  };
  child.stdout?.on('data', (chunk) => capture(chunk, 'stdout'));
  child.stderr?.on('data', (chunk) => capture(chunk, 'stderr'));

  child.on('error', (error) => {
    log(`Не удалось запустить backend ${release.id}: ${error.message}`, 'error');
    handle.tail.push(`spawn error: ${error.message}`);
  });

  child.on('exit', (code, signal) => {
    handle.exited = true;
    handle.exitCode = code;
    handle.exitSignal = signal;
    allHandles.delete(handle);
    log(
      `Backend ${release.id} завершился (код ${code ?? '?'}${signal ? `, сигнал ${signal}` : ''})`,
    );
    if (
      !shuttingDown &&
      !applying &&
      handle.supervised &&
      handle === activeBackend &&
      !handle.stopping
    ) {
      handleUnexpectedExit(handle, code, signal);
    }
  });

  return handle;
}

function isHandleAlive(handle) {
  return Boolean(
    handle &&
      !handle.exited &&
      handle.child.exitCode === null &&
      handle.child.signalCode === null,
  );
}

function killBackendHandle(handle, reason) {
  if (!handle) return Promise.resolve();
  handle.stopping = true;
  if (!isHandleAlive(handle)) return Promise.resolve();
  log(`Останавливаю backend ${handle.release.id}${reason ? ` (${reason})` : ''}`);
  return new Promise((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(hardTimer);
      clearInterval(pollTimer);
      resolve();
    };
    const child = handle.child;
    child.once('exit', finish);
    const hardTimer = setTimeout(finish, 6000);
    const pollTimer = setInterval(() => {
      if (handle.exited || !isHandleAlive(handle)) finish();
    }, 50);

    try {
      if (process.platform === 'win32') {
        // На Windows child.kill() не завершает дерево процессов — используем taskkill /T /F.
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
      } else {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        setTimeout(() => {
          if (isHandleAlive(handle)) {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
          }
        }, 3000).unref?.();
      }
    } catch {
      // ignore
    }
  });
}

function isPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let done = false;
    const finish = (open) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(400, () => finish(true));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

async function waitForPortClosed(port, timeoutMs = 5000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (!(await isPortOpen(port))) return true;
    await sleep(150);
  }
  return false;
}

async function waitForHealth(handle, timeoutMs, abortFn = () => shuttingDown) {
  const startedAt = Date.now();
  const url = `http://127.0.0.1:${apiPort}/api/health`;
  while (Date.now() - startedAt < timeoutMs) {
    if (abortFn()) {
      return { ok: false, aborted: true, error: 'Запуск backend прерван' };
    }
    if (!isHandleAlive(handle)) {
      const tail = handle.tail.length ? `: ${handle.tail.slice(-5).join(' | ')}` : '';
      return {
        ok: false,
        error: `Backend завершился до готовности (код ${handle.exitCode ?? '?'})${
          handle.exitSignal ? `, сигнал ${handle.exitSignal}` : ''
        }${tail}`,
      };
    }
    let timer = null;
    try {
      const controller = new AbortController();
      timer = setTimeout(() => controller.abort(), 2000);
      const response = await fetch(url, { signal: controller.signal });
      if (response.ok) return { ok: true };
    } catch {
      // backend ещё поднимается
    } finally {
      if (timer) clearTimeout(timer);
    }
    await sleep(300);
  }
  return {
    ok: false,
    error: `Backend не ответил на ${url} за ${Math.round(timeoutMs / 1000)} с`,
  };
}

// ---------------------------------------------------------------------------
// Перезапуск при падении и apply/rollback
// ---------------------------------------------------------------------------

function handleUnexpectedExit(handle, code, signal) {
  activeBackend = null;
  const tail = handle.tail.length ? `: ${handle.tail.slice(-5).join(' | ')}` : '';
  errorMessage = `Backend ${handle.release.id} аварийно завершился (код ${code ?? '?'}${
    signal ? `, сигнал ${signal}` : ''
  })${tail}`;
  phase = PHASE.failed;
  persistStatus();
  log(errorMessage, 'error');
  scheduleRestart(handle.release);
}

function scheduleRestart(release) {
  if (shuttingDown || !release) return;
  if (restartTimer) return;
  const delay = crashBackoffMs;
  crashBackoffMs = Math.min(crashBackoffMs * 2, 30000);
  log(`Перезапуск backend ${release.id} запланирован через ${delay} мс`);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    void withBackendLock(async () => {
      if (shuttingDown || applying || activeBackend) return;
      if (shuttingDown) return;
      phase = PHASE.starting;
      persistStatus();
      log(`Перезапуск backend ${release.id}...`);
      const handle = spawnBackend(release);
      const health = await waitForHealth(handle, healthTimeoutMs, () => shuttingDown || applying);
      if (!health.ok) {
        await killBackendHandle(handle, 'неудачный перезапуск');
        await waitForPortClosed(apiPort, 2000);
        if (shuttingDown || applying || health.aborted) return;
        errorMessage = `Backend ${release.id} не запустился при перезапуске: ${health.error}`;
        phase = PHASE.failed;
        persistStatus();
        log(errorMessage, 'error');
        scheduleRestart(release);
        return;
      }
      if (shuttingDown || applying) {
        await killBackendHandle(handle, 'прервано');
        return;
      }
      handle.supervised = true;
      activeBackend = handle;
      crashBackoffMs = 1000;
      phase = PHASE.idle;
      errorMessage = null;
      persistStatus();
      log(`Backend ${release.id} восстановлен (health OK)`);
    });
  }, delay);
}

function loadReleaseMigrateModule(release) {
  const serverRel = release?.serverRel || 'server';
  const migrateFile = path.resolve(release.dir, serverRel, 'database', 'migrate.js');
  if (!existsSync(migrateFile)) return null;
  try {
    const req = createRequire(path.resolve(release.dir, serverRel, 'main.js'));
    return req(migrateFile);
  } catch (error) {
    log(`Не удалось загрузить модуль миграций релиза ${release.id}: ${error?.message ?? error}`, 'error');
    return null;
  }
}

async function refreshKnownSchemaVersion() {
  const release = activeRelease;
  if (!release) return;
  const migrateModule = loadReleaseMigrateModule(release);
  if (!migrateModule || typeof migrateModule.getSchemaVersion !== 'function') {
    knownSchemaVersion = Number.isInteger(release.schemaVersion) ? release.schemaVersion : 1;
    return;
  }
  try {
    const version = await migrateModule.getSchemaVersion({ env: childEnv(), retryAttempts: 2 });
    if (Number.isInteger(version)) {
      knownSchemaVersion = version;
      refreshReleases();
    }
  } catch (error) {
    log(`Не удалось прочитать версию схемы БД: ${error?.message ?? error}`, 'error');
  }
}

function reloadUpdaterConfig() {
  updaterConfig = loadUpdaterConfig({ root: stateRoot, env: { ...fileEnv, ...process.env } });
  updaterState = {
    ...updaterState,
    configured: Boolean(updaterConfig.configured),
    enabled: Boolean(updaterConfig.configured),
    channel: updaterConfig.channel || 'stable',
    lastError: updaterConfig.error || (updaterState.lastCheckAt ? updaterState.lastError : null),
  };
  if (!updaterConfig.configured) updaterState.nextCheckAt = null;
  return updaterConfig;
}

function scheduleUpdater(delayMs = null) {
  if (updaterTimer) {
    clearTimeout(updaterTimer);
    updaterTimer = null;
  }
  if (shuttingDown || !updaterConfig.configured) {
    updaterState.nextCheckAt = null;
    return;
  }
  const delay = delayMs ?? updaterConfig.intervalMs;
  updaterState.nextCheckAt = new Date(Date.now() + delay).toISOString();
  updaterTimer = setTimeout(() => {
    updaterTimer = null;
    void triggerUpdaterCheck();
  }, delay);
  updaterTimer.unref?.();
}

function triggerUpdaterCheck() {
  if (updaterCheckPromise) return updaterCheckPromise;
  const task = (async () => {
    updaterState = {
      ...updaterState,
      configured: Boolean(updaterConfig.configured),
      enabled: Boolean(updaterConfig.configured),
      channel: updaterConfig.channel || 'stable',
      checking: true,
      nextCheckAt: null,
    };
    persistStatus();
    let result;
    try {
      result = await runUpdaterCheck({
        root: stateRoot,
        env: { ...fileEnv, ...process.env },
        config: updaterConfig,
        onLog: (message, level) => log(message, level === 'error' ? 'error' : 'info'),
      });
    } catch (error) {
      result = {
        ok: false,
        configured: Boolean(updaterConfig.configured),
        error: `Ошибка проверки обновлений: ${error?.message ?? error}`,
      };
    }
    updaterState = {
      ...updaterState,
      checking: false,
      lastCheckAt: new Date().toISOString(),
      lastError: result.ok ? null : result.skipped ? null : result.error || 'Ошибка проверки обновлений',
      lastResult: {
        ok: Boolean(result.ok),
        status: result.status || null,
        releaseId: result.release?.id || null,
        skipped: Boolean(result.skipped),
      },
    };
    if (result.ok && result.status === 'published') {
      refreshReleases();
    }
    persistStatus();
    scheduleUpdater();
    return result;
  })();
  updaterCheckPromise = task;
  task.finally(() => {
    if (updaterCheckPromise === task) {
      updaterCheckPromise = null;
      updaterState = { ...updaterState, checking: false };
      persistStatus();
    }
  });
  return task;
}

async function runApply(release) {
  const startedAt = new Date().toISOString();
  const previous = activeRelease;
  const migrateModule = loadReleaseMigrateModule(release);

  try {
    await withBackendLock(async () => {
      if (shuttingDown) return;
      const outcome = await runApplyFlow({
        release,
        previous,
        startedAt,
        log,
        isShuttingDown: () => shuttingDown,
        getSchemaVersion: async () => {
          if (migrateModule && typeof migrateModule.getSchemaVersion === 'function') {
            try {
              const version = await migrateModule.getSchemaVersion({
                env: childEnv(),
                retryAttempts: 2,
              });
              if (Number.isInteger(version)) {
                knownSchemaVersion = version;
                return version;
              }
            } catch (error) {
              log(
                `apply: не удалось прочитать версию схемы БД (${error?.message ?? error}), использую известную`,
                'error',
              );
            }
          }
          return effectiveSchemaVersion();
        },
        runMigrations: async () => {
          if (!migrateModule || typeof migrateModule.runPendingMigrations !== 'function') {
            throw new Error('в релизе отсутствует модуль миграций БД (server/database/migrate.js)');
          }
          const result = await migrateModule.runPendingMigrations({
            env: childEnv(),
            retryAttempts: 1,
          });
          if (Number.isInteger(result?.toVersion)) knownSchemaVersion = result.toVersion;
          return result;
        },
        rollbackSchemaTo: async (targetVersion) => {
          if (!migrateModule || typeof migrateModule.rollbackMigrationsTo !== 'function') {
            throw new Error('в релизе отсутствует поддержка отката миграций БД');
          }
          const result = await migrateModule.rollbackMigrationsTo(targetVersion, {
            env: childEnv(),
            retryAttempts: 1,
          });
          if (Number.isInteger(result?.toVersion)) knownSchemaVersion = result.toVersion;
          return result;
        },
        canRollbackSchemaTo: async (targetVersion) =>
          Boolean(
            migrateModule &&
              typeof migrateModule.canRollbackSchemaTo === 'function' &&
              migrateModule.canRollbackSchemaTo(targetVersion),
          ),
        onPhase: (nextPhase) => {
          if (nextPhase === 'rolling_back') {
            phase = PHASE.rollingBack;
            targetRelease = release;
            persistStatus();
          }
        },
        stopBackend: async () => {
          const oldHandle = activeBackend;
          activeBackend = null;
          if (oldHandle) {
            await killBackendHandle(oldHandle, 'apply');
            await waitForPortClosed(apiPort, 5000);
          }
        },
        spawnBackend: async (targetReleaseInfo) => spawnBackend(targetReleaseInfo),
        waitHealth: async (handle) => waitForHealth(handle, healthTimeoutMs, () => shuttingDown),
        killBackend: async (handle, reason) => {
          await killBackendHandle(handle, reason);
          await waitForPortClosed(apiPort, 5000);
        },
      });

      if (outcome.aborted) return;

      if (outcome.ok) {
        const candidate = outcome.handle;
        candidate.supervised = true;
        activeBackend = candidate;
        activeRelease = release;
        knownSchemaVersion = outcome.schemaTo;
        persistActive();
        refreshReleases();
        phase = PHASE.idle;
        errorMessage = null;
        reloadRequired = true;
        targetRelease = null;
        lastApply = {
          releaseId: release.id,
          ok: true,
          rolledBackTo: null,
          error: null,
          startedAt,
          finishedAt: new Date().toISOString(),
        };
        persistStatus();
        log(
          `apply: релиз ${release.id} применён и активен (health OK${
            outcome.migrated ? `, схема БД ${outcome.schemaFrom} -> ${outcome.schemaTo}` : ''
          })`,
        );
        return;
      }

      if (outcome.migrationFailed) knownSchemaVersion = outcome.schemaFrom;
      const rollbackOk = Boolean(outcome.rollbackOk);
      if (rollbackOk && outcome.handle) {
        outcome.handle.supervised = true;
        activeBackend = outcome.handle;
        knownSchemaVersion = outcome.schemaTo;
      }
      phase = PHASE.failed;
      errorMessage = outcome.error;
      reloadRequired = false;
      targetRelease = null;
      lastApply = {
        releaseId: release.id,
        ok: false,
        rolledBackTo: outcome.rolledBackTo ?? null,
        error: outcome.error,
        startedAt,
        finishedAt: new Date().toISOString(),
      };
      persistStatus();
      log(`apply: ${outcome.error}`, 'error');

      if (
        previous &&
        !rollbackOk &&
        !outcome.activeUntouched &&
        !shuttingDown &&
        isReleaseCompatibleWithSchema(previous, effectiveSchemaVersion())
      ) {
        scheduleRestart(previous);
      }
    });
  } catch (error) {
    const details = `Ошибка применения релиза ${release.id}: ${error?.message ?? error}`;
    phase = PHASE.failed;
    errorMessage = details;
    targetRelease = null;
    lastApply = {
      releaseId: release.id,
      ok: false,
      rolledBackTo: null,
      error: details,
      startedAt,
      finishedAt: new Date().toISOString(),
    };
    persistStatus();
    log(details, 'error');
  } finally {
    applying = false;
  }
}

// ---------------------------------------------------------------------------
// Gateway и Control API
// ---------------------------------------------------------------------------

function isLoopbackRequest(req) {
  const address = req.socket?.remoteAddress || '';
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

const staticMiddlewareCache = new Map();
function getStaticMiddleware(release) {
  const key = `${release.dir}|${release.webRel}`;
  let middleware = staticMiddlewareCache.get(key);
  if (!middleware) {
    const webDir = path.resolve(release.dir, release.webRel);
    middleware = express.static(webDir, { index: 'index.html' });
    staticMiddlewareCache.set(key, middleware);
  }
  return middleware;
}

let lastProxyErrorLogAt = 0;
function handleProxyError(error, _req, res) {
  const now = Date.now();
  if (now - lastProxyErrorLogAt > 5000) {
    lastProxyErrorLogAt = now;
    log(`gateway: backend недоступен (${error?.code || error?.message || error})`, 'error');
  }
  if (!res) return;
  if (typeof res.writeHead === 'function' && !res.headersSent) {
    try {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          statusCode: 502,
          message: 'Backend временно недоступен (перезапуск или обновление версии)',
        }),
      );
    } catch {
      // ignore
    }
  } else if (typeof res.end === 'function') {
    try {
      res.end();
    } catch {
      // ignore
    }
  }
}

function createGatewayApp() {
  const app = express();
  app.disable('x-powered-by');

  app.use('/runtime', express.json({ limit: '64kb' }));

  app.get('/runtime/status', (req, res) => {
    if (!isLoopbackRequest(req)) {
      return res.status(403).json({ error: 'Runtime control API доступен только с loopback' });
    }
    const changed = refreshReleases();
    if (changed) persistStatus();
    res.json(buildStatus());
  });

  app.get('/runtime/releases', (req, res) => {
    if (!isLoopbackRequest(req)) {
      return res.status(403).json({ error: 'Runtime control API доступен только с loopback' });
    }
    res.json({ runtime: true, releases: readReleaseNotesHistory() });
  });

  app.post('/runtime/updater/check', (req, res) => {
    if (!isLoopbackRequest(req)) {
      return res.status(403).json({ error: 'Runtime control API доступен только с loopback' });
    }
    if (updaterCheckPromise) {
      return res
        .status(202)
        .json({ accepted: false, inProgress: true, status: buildStatus() });
    }
    reloadUpdaterConfig();
    if (!updaterConfig.configured) {
      persistStatus();
      return res.status(400).json({
        error:
          updaterConfig.error ||
          'Внешняя проверка обновлений не настроена (укажите URL источника в .dev-brain/runtime/config.json)',
        status: buildStatus(),
      });
    }
    log(`updater: ручная проверка обновлений (${updaterConfig.url}, канал ${updaterConfig.channel})`);
    void triggerUpdaterCheck();
    return res.status(202).json({ accepted: true, status: buildStatus() });
  });

  app.post('/runtime/apply', (req, res) => {
    if (!isLoopbackRequest(req)) {
      return res.status(403).json({ error: 'Runtime control API доступен только с loopback' });
    }
    if (applying || phase === PHASE.applying || phase === PHASE.rollingBack) {
      return res.status(202).json({ accepted: false, inProgress: true, status: buildStatus() });
    }
    const releaseId = typeof req.body?.releaseId === 'string' ? req.body.releaseId.trim() : '';
    if (!releaseId) {
      return res.status(400).json({ error: 'Поле releaseId обязательно' });
    }
    const info = inspectRelease(releaseId);
    if (!info) {
      return res
        .status(404)
        .json({ error: `Релиз "${releaseId}" не найден в .dev-brain/releases/` });
    }
    if (info.id !== releaseId) {
      return res.status(400).json({
        error: `Идентификатор релиза "${releaseId}" не совпадает с manifest.id "${info.id}"`,
      });
    }
    if (!info.ready) {
      return res.status(400).json({ error: `Релиз "${releaseId}" не готов: ${info.reason}` });
    }
    if (activeRelease && info.id === activeRelease.id) {
      return res
        .status(200)
        .json({ accepted: false, alreadyActive: true, status: buildStatus() });
    }
    const schemaCheck = evaluateApplySchema({
      release: info,
      currentSchemaVersion: effectiveSchemaVersion(),
      previousRelease: activeRelease,
      canRollbackSchemaTo: true,
    });
    if (!schemaCheck.ok) {
      return res.status(400).json({ error: schemaCheck.error });
    }

    // Single-flight: флаг выставляется синхронно до ответа/планирования работы.
    applying = true;
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    phase = PHASE.applying;
    targetRelease = info;
    errorMessage = null;
    reloadRequired = false;
    persistStatus();
    log(`apply: получен запрос на релиз ${info.id}, запускаю переключение`);
    res.status(202).json({ accepted: true, status: buildStatus() });
    void runApply(info);
  });

  app.use('/runtime', (_req, res) => {
    res.status(404).json({ error: 'Неизвестный runtime endpoint' });
  });

  // Монтируем прокси на корень с pathFilter: при mount на /api Express срезает
  // префикс из req.url, и backend получает неполный путь.
  const proxy = createProxyMiddleware({
    pathFilter: ['/api', '/socket.io', '/ws'],
    target: `http://127.0.0.1:${apiPort}`,
    changeOrigin: true,
    ws: true,
    on: {
      error: handleProxyError,
    },
  });
  app.use(proxy);

  // Статика активного релиза + SPA-fallback; активный релиз может смениться без рестарта gateway.
  app.use((req, res, next) => {
    const release = activeRelease;
    if (!release) {
      return res.status(503).send('Активный релиз недоступен. Выполните: npm run release');
    }
    getStaticMiddleware(release)(req, res, (staticError) => {
      if (staticError) return next(staticError);
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      const webDir = path.resolve(release.dir, release.webRel);
      const indexPath = path.join(webDir, 'index.html');
      if (existsSync(indexPath)) {
        // root обязателен: путь релиза лежит в .dev-brain (сегмент с точкой),
        // и sendFile без root считает его dotfile и отвечает 404.
        return res.sendFile('index.html', { root: webDir });
      }
      return res.status(503).send('WebUI не собран в активном релизе');
    });
  });

  app.use((_req, res) => {
    res.status(404).send('Not found');
  });

  app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Некорректный JSON в теле запроса' });
    }
    log(`gateway: ошибка обработки запроса: ${err?.message ?? err}`, 'error');
    if (!res.headersSent) res.status(500).send('Internal error');
  });

  return app;
}

function startGateway() {
  return new Promise((resolve, reject) => {
    const app = createGatewayApp();
    const host = envValue('WEB_HOST', '127.0.0.1');
    const server = app.listen(webPort, host, () => {
      log(`Gateway запущен: http://${host}:${webPort}`);
      resolve(server);
    });
    server.on('error', (error) => {
      reject(error);
    });
  });
}

// ---------------------------------------------------------------------------
// Жизненный цикл
// ---------------------------------------------------------------------------

function chooseInitialRelease() {
  const ready = scanReadyReleases();
  if (ready.length === 0) {
    const message =
      'Нет готовых релизов в .dev-brain/releases/. Соберите релиз командой: npm run release';
    log(message, 'error');
    console.error(`[runtime] ${message}`);
    process.exit(1);
  }
  const activeState = readJsonFile(activeFile);
  let chosen = null;
  if (activeState?.releaseId) {
    chosen = ready.find((release) => release.id === activeState.releaseId) ?? null;
    if (!chosen) {
      log(
        `Релиз ${activeState.releaseId} из active.json не найден или не ready — выбираю последний готовый`,
      );
    }
  }
  if (!chosen) chosen = ready[0];
  activeRelease = chosen;
  refreshReleases();
  persistActive();
  log(`Активный релиз: ${chosen.id} (commit ${chosen.commit || '?'}, builtAt ${chosen.builtAt || '?'})`);
}

async function runInitialStart() {
  let delay = 1000;
  while (!shuttingDown) {
    if (applying) {
      await sleep(200);
      continue;
    }
    if (activeBackend?.supervised) return;
    const release = activeRelease;
    phase = PHASE.starting;
    persistStatus();
    log(`Запуск backend ${release.id}...`);

    const outcome = await withBackendLock(async () => {
      if (shuttingDown || applying || activeBackend?.supervised) return 'skip';
      phase = PHASE.starting;
      persistStatus();
      const handle = spawnBackend(release);
      const health = await waitForHealth(handle, healthTimeoutMs, () => shuttingDown || applying);
      if (health.ok) {
        if (shuttingDown || applying) {
          await killBackendHandle(handle, 'прервано');
          return 'skip';
        }
        handle.supervised = true;
        activeBackend = handle;
        crashBackoffMs = 1000;
        phase = PHASE.idle;
        errorMessage = null;
        persistStatus();
        log(`Backend ${release.id} готов (health OK)`);
        return 'ok';
      }
      await killBackendHandle(handle, 'ошибка старта');
      await waitForPortClosed(apiPort, 2000);
      if (health.aborted) return 'aborted';
      errorMessage = `Не удалось запустить backend ${release.id}: ${health.error}`;
      phase = PHASE.failed;
      persistStatus();
      log(errorMessage, 'error');
      return 'failed';
    });

    if (outcome === 'ok' || outcome === 'skip') return;
    if (outcome === 'aborted') {
      if (shuttingDown) return;
      while (applying && !shuttingDown) await sleep(200);
      if (shuttingDown) return;
      if (activeBackend) return;
      // apply мог завершиться откатом/ошибкой — даём шанс планировщику перезапуска
      if (restartTimer) return;
    }
    log(`Повтор запуска backend ${activeRelease.id} через ${delay} мс`);
    await sleep(delay);
    delay = Math.min(delay * 2, 30000);
  }
}

async function shutdown(signal, code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`Получен ${signal}, останавливаю runtime...`);
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  if (scanTimer) {
    clearInterval(scanTimer);
    scanTimer = null;
  }
  if (updaterTimer) {
    clearTimeout(updaterTimer);
    updaterTimer = null;
  }
  if (gatewayServer) {
    await new Promise((resolve) => {
      try {
        gatewayServer.close(() => resolve());
      } catch {
        resolve();
      }
      setTimeout(resolve, 1000).unref?.();
    });
  }
  const handles = [...allHandles];
  await Promise.all(handles.map((handle) => killBackendHandle(handle, 'shutdown')));
  if (activeBackend) activeBackend = null;
  removeEnabledMarker();
  phase = PHASE.idle;
  targetRelease = null;
  persistStatus();
  log('Runtime остановлен.');
  process.exit(code);
}

function killChildrenSyncOnExit() {
  for (const handle of allHandles) {
    if (!isHandleAlive(handle)) continue;
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(handle.child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
      } else {
        handle.child.kill('SIGKILL');
      }
    } catch {
      // ignore
    }
  }
  removeEnabledMarker();
}

async function main() {
  ensureDirs();
  ensureDesktopConfig();
  seedBundledState();
  log(`Старт runtime-супервизора (api :${apiPort}, web :${webPort}, root ${root}, state ${stateRoot})`);

  chooseInitialRelease();
  writeEnabledMarker();
  phase = PHASE.starting;
  errorMessage = null;
  persistStatus();

  try {
    gatewayServer = await startGateway();
  } catch (error) {
    log(`Не удалось запустить gateway на порту ${webPort}: ${error.message}`, 'error');
    removeEnabledMarker();
    phase = PHASE.failed;
    errorMessage = `Gateway не запустился на порту ${webPort}: ${error.message}`;
    persistStatus();
    process.exit(1);
  }

  scanTimer = setInterval(() => {
    if (shuttingDown) return;
    if (refreshReleases()) persistStatus();
  }, 5000);

  void refreshKnownSchemaVersion().then(() => {
    if (!shuttingDown) persistStatus();
  });

  reloadUpdaterConfig();
  if (updaterConfig.configured) {
    log(
      `updater: внешний источник настроен (${updaterConfig.url}, канал ${updaterConfig.channel}, интервал ${updaterConfig.intervalMs} мс)`,
    );
    scheduleUpdater(Math.min(2000, updaterConfig.intervalMs));
  } else if (updaterConfig.error) {
    log(`updater: конфигурация некорректна — проверка отключена: ${updaterConfig.error}`, 'error');
  }
  persistStatus();

  process.on('SIGINT', () => void shutdown('SIGINT', 0));
  process.on('SIGTERM', () => void shutdown('SIGTERM', 0));
  if (process.platform === 'win32') {
    process.on('SIGBREAK', () => void shutdown('SIGBREAK', 0));
  }
  process.on('exit', killChildrenSyncOnExit);
  process.on('unhandledRejection', (reason) => {
    log(`Необработанная ошибка: ${reason?.stack || reason}`, 'error');
  });

  void runInitialStart();
}

main().catch((error) => {
  log(`Критическая ошибка runtime: ${error?.stack || error}`, 'error');
  removeEnabledMarker();
  process.exit(1);
});
