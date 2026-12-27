import { spawn } from 'child_process';

/**
 * Промежуточный launcher: запускается detached от NestJS-сервера, порождает
 * detached-процесс harness-worker и сразу выходит. Благодаря этому worker
 * остаётся сиротой и не попадает в дерево процессов `nest start --watch`,
 * которое Nest CLI убивает через `taskkill /T /F` при каждом перезапуске.
 */
const workerPath = process.argv[2];
const jobPath = process.argv[3];

if (!workerPath || !jobPath) {
  process.exit(1);
}

try {
  const child = spawn(process.execPath, [workerPath, jobPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: process.env,
  });
  child.unref();
} catch {
  // ignore
}

process.exit(0);
