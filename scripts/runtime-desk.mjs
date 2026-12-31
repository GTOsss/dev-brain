import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Запуск desktop-окна Dev Brain против runtime-супервизора.
 *
 * Режимы:
 *   node scripts/runtime-desk.mjs         — `tauri dev` с runtime-конфигом: окно грузит
 *                                           gateway :5173 без beforeDevCommand/Vite;
 *   node scripts/runtime-desk.mjs --app   — собранное Tauri-приложение, которому через
 *                                           DEV_BRAIN_DESKTOP_URL передаётся URL gateway.
 *
 * Если runtime-супервизор уже отвечает на /runtime/status, он переиспользуется и остаётся
 * работать после закрытия окна. Если нет — скрипт запускает scripts/runtime.mjs, ждёт
 * готовности активного релиза и останавливает супервизор при закрытии окна.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtimeScript = path.join(root, 'scripts', 'runtime.mjs');
const tauriCli = path.join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
const tauriDir = path.join(root, 'web', 'src-tauri');
const runtimeConfig = path.join(tauriDir, 'tauri.runtime.conf.json');
const exeName = process.platform === 'win32' ? 'dev-brain-desktop.exe' : 'dev-brain-desktop';
const tauriExe = path.join(tauriDir, 'target', 'release', exeName);
const enabledFile = path.join(root, '.dev-brain', 'runtime', 'enabled');

function readEnvFile(file) {
  const result = {};
  if (!existsSync(file)) return result;
  let content = '';
  try {
    content = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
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

const fileEnv = readEnvFile(path.join(root, '.env'));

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

const webPort = Number(envValue('WEB_PORT', '5173'));
const apiPort = envValue('API_PORT', '3001');
const healthTimeoutMs = Number(envValue('RUNTIME_HEALTH_TIMEOUT_MS', '45000'));
const readyTimeoutMs = Number(
  envValue(
    'RUNTIME_DESK_READY_TIMEOUT_MS',
    String((Number.isFinite(healthTimeoutMs) && healthTimeoutMs > 0 ? healthTimeoutMs : 45000) + 20000),
  ),
);

if (!Number.isInteger(webPort) || webPort <= 0 || webPort > 65535) {
  console.error(`[runtime-desk] Некорректный WEB_PORT: ${webPort}`);
  process.exit(1);
}
if (!Number.isFinite(readyTimeoutMs) || readyTimeoutMs <= 0) {
  console.error(`[runtime-desk] Некорректный RUNTIME_DESK_READY_TIMEOUT_MS: ${readyTimeoutMs}`);
  process.exit(1);
}

const gatewayUrl = `http://127.0.0.1:${webPort}`;

function log(message, level = 'info') {
  const out = level === 'error' ? console.error : console.log;
  out(`[runtime-desk] ${message}`);
}

function fail(message) {
  log(message, 'error');
  process.exit(1);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseMode(argv) {
  let app = false;
  for (const arg of argv) {
    if (arg === '--app') {
      app = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Запуск desktop-окна Dev Brain на runtime-gateway (:5173).',
          '',
          'Использование:',
          '  node scripts/runtime-desk.mjs         tauri dev с runtime-конфигом (без Vite)',
          '  node scripts/runtime-desk.mjs --app   собранное Tauri-приложение с remote URL gateway',
        ].join('\n'),
      );
      process.exit(0);
    }
    console.error(`[runtime-desk] Неизвестный аргумент: ${arg}`);
    process.exit(1);
  }
  return { app };
}

async function fetchRuntimeStatus(timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${gatewayUrl}/runtime/status`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return { state: 'http-error', status: response.status };
    let data = null;
    try {
      data = await response.json();
    } catch {
      return { state: 'not-runtime' };
    }
    if (!data || data.runtime !== true) return { state: 'not-runtime' };
    return { state: 'ok', status: data };
  } catch (error) {
    return { state: 'unreachable', error };
  } finally {
    clearTimeout(timer);
  }
}

let runtimeChild = null;
let runtimeExit = null;

function describeRuntimeExit() {
  if (!runtimeExit) return 'runtime-супервизор недоступен';
  if (runtimeExit.error) return `не удалось запустить runtime: ${runtimeExit.error.message}`;
  const code = runtimeExit.code ?? '?';
  const signal = runtimeExit.signal ? `, сигнал ${runtimeExit.signal}` : '';
  return `runtime-супервизор завершился до готовности (код ${code}${signal})`;
}

function cleanupEnabledMarker(pid) {
  try {
    if (!existsSync(enabledFile)) return;
    const data = JSON.parse(readFileSync(enabledFile, 'utf8'));
    if (data?.pid === pid) rmSync(enabledFile, { force: true });
  } catch {
    // маркер мог быть уже удалён/перезаписан
  }
}

async function stopStartedRuntime() {
  const child = runtimeChild;
  if (!child || runtimeExit) return;
  const pid = child.pid;
  if (!pid) return;
  log('Останавливаю runtime-супервизор, запущенный этим скриптом...');
  await new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const done = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve();
    };
    child.once('exit', done);
    timer = setTimeout(done, 6000);
    try {
      if (process.platform === 'win32') {
        // На Windows child.kill() не завершает дерево процессов — используем taskkill /T /F.
        spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
        done();
      } else {
        child.kill('SIGINT');
      }
    } catch {
      done();
    }
  });
  cleanupEnabledMarker(pid);
}

async function ensureRuntimeReady() {
  const initial = await fetchRuntimeStatus();
  if (initial.state === 'http-error' || initial.state === 'not-runtime') {
    throw new Error(
      `Порт ${webPort} занят процессом, который не является runtime-супервизором ` +
        `(возможно, Vite dev). Остановите его или задайте другой WEB_PORT.`,
    );
  }

  let status = initial.state === 'ok' ? initial.status : null;
  if (status) {
    log(`Использую уже запущенный runtime-супервизор: ${gatewayUrl}`);
  } else {
    if (!existsSync(runtimeScript)) {
      throw new Error(`Не найден ${path.relative(root, runtimeScript)}`);
    }
    log('Runtime-супервизор не запущен — поднимаю scripts/runtime.mjs...');
    runtimeChild = spawn(process.execPath, [runtimeScript], {
      cwd: root,
      env: { ...process.env },
      stdio: 'inherit',
      windowsHide: true,
    });
    runtimeChild.on('error', (error) => {
      runtimeExit = { error };
    });
    runtimeChild.on('exit', (code, signal) => {
      runtimeExit = { code, signal };
    });
  }

  const startedAt = Date.now();
  let lastPhase = '';
  let lastError = null;
  let lastLogAt = 0;

  while (Date.now() - startedAt < readyTimeoutMs) {
    if (runtimeExit) throw new Error(describeRuntimeExit());
    const probe = await fetchRuntimeStatus(1200);
    if (probe.state === 'ok') {
      status = probe.status;
      lastPhase = status.phase || '';
      if (status.error) lastError = status.error;
      if (status.phase === 'idle' && status.active) return status;
    }
    if (Date.now() - lastLogAt > 3000) {
      lastLogAt = Date.now();
      log(`Ожидаю готовность runtime (${lastPhase || 'нет статуса'})...`);
    }
    await sleep(350);
  }

  throw new Error(
    `Runtime не готов за ${Math.round(readyTimeoutMs / 1000)} с` +
      (lastError ? `: ${lastError}` : lastPhase ? ` (фаза ${lastPhase})` : ''),
  );
}

let windowChild = null;
let stopping = false;

async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  if (windowChild && windowChild.exitCode === null) {
    try {
      windowChild.kill();
    } catch {
      // процесс уже завершился
    }
  }
  await stopStartedRuntime();
  process.exit(code);
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));
if (process.platform === 'win32') {
  process.on('SIGBREAK', () => void shutdown(0));
}

function spawnWindow({ app }) {
  if (app) {
    if (!existsSync(tauriExe)) {
      throw new Error(
        `Собранное Tauri-приложение не найдено: ${path.relative(root, tauriExe)}. ` +
          'Выполните: npm run build:tauri',
      );
    }
    log(`Запускаю собранное Tauri-приложение на ${gatewayUrl}`);
    return spawn(tauriExe, [], {
      cwd: root,
      env: { ...process.env, DEV_BRAIN_DESKTOP_URL: gatewayUrl },
      stdio: 'inherit',
    });
  }

  if (!existsSync(tauriCli)) {
    throw new Error(`Не найден Tauri CLI: ${path.relative(root, tauriCli)}`);
  }
  if (!existsSync(runtimeConfig)) {
    throw new Error(`Не найден конфиг ${path.relative(root, runtimeConfig)}`);
  }
  log(`Запускаю tauri dev на ${gatewayUrl} (без Vite/beforeDevCommand)`);
  return spawn(process.execPath, [tauriCli, 'dev', '--config', runtimeConfig], {
    cwd: path.join(root, 'web'),
    env: { ...process.env },
    stdio: 'inherit',
  });
}

async function main() {
  const mode = parseMode(process.argv.slice(2));

  let status;
  try {
    status = await ensureRuntimeReady();
  } catch (error) {
    await stopStartedRuntime();
    fail(error?.message ?? String(error));
  }

  const activeId = status.active?.id ?? '—';
  log(`Runtime готов: активный релиз ${activeId} (gateway :${webPort}, API :${apiPort})`);

  let child;
  try {
    child = spawnWindow(mode);
  } catch (error) {
    await stopStartedRuntime();
    fail(error?.message ?? String(error));
  }
  windowChild = child;

  const exitCode = await new Promise((resolve) => {
    child.on('error', (error) => {
      log(`Не удалось запустить окно: ${error.message}`, 'error');
      resolve(1);
    });
    child.on('exit', (code, signal) => {
      if (signal && code === null) resolve(1);
      else resolve(code ?? 0);
    });
  });

  await stopStartedRuntime();
  process.exit(exitCode);
}

void main();
