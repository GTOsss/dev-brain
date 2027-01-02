import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Точка входа установленного desktop-приложения (запускается Tauri-оболочкой
 * через встроенный node.exe). Поднимает runtime-супервизор с пользовательским
 * каталогом состояния (%LOCALAPPDATA%\Dev Brain), подбирает свободные порты,
 * переиспользует уже запущенный экземпляр и сообщает окну URL строкой
 * `DEV_BRAIN_READY <url>` в stdout. Вся изменяемая часть (БД, DATA_DIR,
 * релизы, логи, config.json) живёт в пользовательском каталоге, а не в
 * Program Files.
 */

const resourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function resolveStateHome() {
  const configured = process.env.DEV_BRAIN_HOME;
  if (configured && configured.trim()) return path.resolve(configured.trim());
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'Dev Brain');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Dev Brain');
  }
  const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(dataHome, 'dev-brain');
}

const stateHome = resolveStateHome();
const runtimeDirName = '.dev-brain';
const runtimeDir = path.join(stateHome, runtimeDirName);
const enabledFile = path.join(runtimeDir, 'runtime', 'enabled');
const runtimeScript = path.join(resourceRoot, 'scripts', 'runtime.mjs');

function emitReady(url) {
  process.stdout.write(`DEV_BRAIN_READY ${url}\n`);
}

function log(message, level = 'info') {
  const out = level === 'error' ? process.stderr : process.stderr;
  out.write(`[desktop-entry] ${message}\n`);
}

function readEnabledMarker() {
  try {
    if (!existsSync(enabledFile)) return null;
    const parsed = JSON.parse(readFileSync(enabledFile, 'utf8').replace(/^\uFEFF/, ''));
    if (!parsed || !Number.isInteger(parsed.webPort)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function probeRuntimeStatus(webPort, timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`http://127.0.0.1:${webPort}/runtime/status`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return null;
    const data = await response.json();
    return data && data.runtime === true ? data : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    server.listen(port, '127.0.0.1');
  });
}

async function pickPorts() {
  const baseWeb = Number(process.env.WEB_PORT || 5173);
  const baseApi = Number(process.env.API_PORT || 3001);
  const webStart = Number.isInteger(baseWeb) && baseWeb > 0 ? baseWeb : 5173;
  const apiStart = Number.isInteger(baseApi) && baseApi > 0 ? baseApi : 3001;
  for (let offset = 0; offset < 25; offset += 1) {
    const webPort = webStart + offset;
    const apiPort = apiStart + offset;
    if (webPort > 65535 || apiPort > 65535) break;
    if (webPort === apiPort) continue;
    if ((await isPortFree(webPort)) && (await isPortFree(apiPort))) {
      return { webPort, apiPort };
    }
  }
  throw new Error('Не удалось найти свободные порты для gateway/API (диапазон 25 попыток)');
}

function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch {
    // процесс уже завершился
  }
}

async function main() {
  mkdirSync(stateHome, { recursive: true });
  mkdirSync(runtimeDir, { recursive: true });

  // 1. Уже запущенный экземпляр — переиспользуем его runtime (single instance).
  const existing = readEnabledMarker();
  if (existing && existing.webPort) {
    let status = await probeRuntimeStatus(existing.webPort, 1200);
    // Первый экземпляр мог только что записать enabled и ещё поднимать backend.
    if (!status && isPidAlive(Number(existing.pid))) {
      for (let attempt = 0; attempt < 40 && !status; attempt += 1) {
        await sleep(500);
        status = await probeRuntimeStatus(existing.webPort, 1200);
      }
    }
    if (status) {
      const url = `http://127.0.0.1:${existing.webPort}`;
      log(`Использую уже запущенный runtime: ${url}`);
      emitReady(url);
      keepAlive(null);
      return;
    }
  }

  if (!existsSync(runtimeScript)) {
    throw new Error(`Не найден runtime-супервизор: ${runtimeScript}`);
  }

  const { webPort, apiPort } = await pickPorts();
  log(`Запускаю runtime (home ${stateHome}, web ${webPort}, api ${apiPort})`);

  const resourceNodeModules = path.join(resourceRoot, 'node_modules');
  const nodePath = [resourceNodeModules, process.env.NODE_PATH || ''].filter(Boolean).join(path.delimiter);
  const child = spawn(process.execPath, [runtimeScript], {
    cwd: resourceRoot,
    env: {
      ...process.env,
      NODE_PATH: nodePath,
      DEV_BRAIN_HOME: stateHome,
      DEV_BRAIN_DESKTOP: '1',
      DEV_BRAIN_STATIC_WEB: '0',
      DB_DRIVER: process.env.DB_DRIVER || 'sqlite',
      DB_PATH: process.env.DB_PATH || path.join(stateHome, 'data', 'dev-brain.sqlite'),
      DATA_DIR: process.env.DATA_DIR || path.join(stateHome, 'data'),
      WEB_PORT: String(webPort),
      API_PORT: String(apiPort),
      WEB_HOST: '127.0.0.1',
      API_HOST: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let exited = false;
  let exitInfo = null;
  child.on('error', (error) => {
    exited = true;
    exitInfo = error.message;
  });
  child.on('exit', (code, signal) => {
    exited = true;
    exitInfo = `код ${code ?? '?'}${signal ? `, сигнал ${signal}` : ''}`;
  });

  const forward = (chunk, isError) => {
    const text = chunk.toString();
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      (isError ? process.stderr : process.stderr).write(`${line}\n`);
    }
  };
  child.stdout?.on('data', (chunk) => forward(chunk, false));
  child.stderr?.on('data', (chunk) => forward(chunk, true));

  const readyTimeoutMs = Number(
    process.env.RUNTIME_DESK_READY_TIMEOUT_MS ||
      (Number(process.env.RUNTIME_HEALTH_TIMEOUT_MS || 45000) || 45000) + 20000,
  );
  const startedAt = Date.now();
  while (Date.now() - startedAt < readyTimeoutMs) {
    if (exited) {
      throw new Error(`Runtime завершился до готовности (${exitInfo})`);
    }
    const status = await probeRuntimeStatus(webPort, 1200);
    if (status && status.phase === 'idle' && status.active) {
      const url = `http://127.0.0.1:${webPort}`;
      log(`Runtime готов (релиз ${status.active.id ?? '?'}): ${url}`);
      emitReady(url);
      keepAlive(child);
      return;
    }
    await sleep(350);
  }
  killTree(child.pid);
  throw new Error(`Runtime не готов за ${Math.round(readyTimeoutMs / 1000)} с`);
}

function keepAlive(child) {
  let stopping = false;
  const stop = (code = 0) => {
    if (stopping) return;
    stopping = true;
    if (child?.pid) killTree(child.pid);
    process.exit(code);
  };
  if (child) {
    child.on('exit', (code) => {
      if (!stopping) process.exit(code ?? 0);
    });
  }
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));
  if (process.platform === 'win32') {
    process.on('SIGBREAK', () => stop(0));
  }
  // Родительский Tauri-процесс при закрытии окна убивает дерево процессов,
  // но если он просто закроет pipes — завершаем runtime корректно.
  process.stdin.resume();
  process.stdin.on('end', () => stop(0));
  process.stdin.on('close', () => stop(0));
  process.stdin.on('error', () => undefined);
}

main().catch((error) => {
  log(error?.message ?? String(error), 'error');
  process.exitCode = 1;
});
