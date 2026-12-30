import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverDir = path.join(root, 'server');
const serverEntry = path.join(serverDir, 'dist', 'main.js');
const exeName = process.platform === 'win32' ? 'dev-brain-desktop.exe' : 'dev-brain-desktop';
const tauriExe = path.join(root, 'web', 'src-tauri', 'target', 'release', exeName);

function fail(message) {
  console.error(`[start] ${message}`);
  process.exit(1);
}

if (!existsSync(serverEntry)) {
  fail('Бэкенд не собран: нет server/dist/main.js. Выполните: npm run build');
}
if (!existsSync(tauriExe)) {
  fail(
    `Tauri-приложение не собрано: нет ${path.relative(root, tauriExe)}. Выполните: npm run build`,
  );
}

let fileApiPort = null;
const envFile = path.join(root, '.env');
if (existsSync(envFile)) {
  const match = readFileSync(envFile, 'utf8').match(/^\s*API_PORT\s*=\s*(\d+)/m);
  if (match) fileApiPort = match[1];
}
const apiPort = process.env.API_PORT || fileApiPort || '3001';
const healthUrl = `http://127.0.0.1:${apiPort}/api/health`;

let backend = null;
let tauri = null;
let shuttingDown = false;

function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  try {
    child.kill();
  } catch {
    // процесс уже завершился
  }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  stopChild(tauri);
  stopChild(backend);
  const timer = setTimeout(() => process.exit(code), 300);
  timer.unref();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

backend = spawn(process.execPath, ['dist/main.js'], {
  cwd: serverDir,
  env: {
    ...process.env,
    NODE_ENV: 'production',
    DEV_BRAIN_STATIC_WEB: '0',
    API_PORT: apiPort,
  },
  stdio: ['ignore', 'inherit', 'inherit'],
  windowsHide: true,
});

backend.on('error', (error) => {
  console.error(`[start] Не удалось запустить бэкенд: ${error.message}`);
  shutdown(1);
});

backend.on('exit', (code) => {
  if (shuttingDown) return;
  console.error(`[start] Бэкенд завершился (код ${code ?? '?'})`);
  shutdown(1);
});

async function waitForHealth(timeoutMs = 60000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (shuttingDown) return false;
    try {
      const response = await fetch(healthUrl);
      if (response.ok) return true;
    } catch {
      // API ещё стартует
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

const healthy = await waitForHealth();
if (!healthy) {
  console.error(`[start] API не ответил на ${healthUrl}`);
  shutdown(1);
} else if (!shuttingDown) {
  console.log(`[start] API готов: http://127.0.0.1:${apiPort}/api`);
  console.log(`[start] Запускаю Tauri: ${path.relative(root, tauriExe)}`);
  tauri = spawn(tauriExe, [], { cwd: root, stdio: 'ignore' });
  tauri.on('error', (error) => {
    console.error(`[start] Не удалось запустить Tauri: ${error.message}`);
    shutdown(1);
  });
  tauri.on('exit', (code) => {
    shutdown(code ?? 0);
  });
}
