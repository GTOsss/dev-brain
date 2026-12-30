import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConfigService } from '@nestjs/config';
import {
  extractOpencodeSessionDirectory,
  isSameSessionDirectory,
  normalizeSessionDirectory,
} from '../src/opencode/opencode-session-location';
import { OpencodeService } from '../src/opencode/opencode.service';
import { HarnessPresetsService } from '../src/harness/harness-presets.service';

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/** Ищет исполняемый файл opencode (как OpencodeService.resolveBinary, но для теста). */
function findOpencodeBinary(): string | null {
  const configured = (process.env.OPENCODE_BIN || 'opencode').trim();
  const candidates: string[] = [];
  if (path.isAbsolute(configured) || configured.includes('/') || configured.includes('\\')) {
    candidates.push(configured);
    if (process.platform === 'win32' && !/\.[a-z0-9]+$/i.test(configured)) {
      candidates.push(`${configured}.exe`, `${configured}.cmd`);
    }
  } else {
    for (const dir of (process.env.PATH ?? process.env.Path ?? '')
      .split(path.delimiter)
      .filter(Boolean)) {
      if (process.platform === 'win32') {
        candidates.push(
          path.join(dir, `${configured}.exe`),
          path.join(dir, `${configured}.cmd`),
          path.join(dir, configured),
        );
      } else {
        candidates.push(path.join(dir, configured));
      }
    }
  }
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      if (statSync(candidate).isDirectory()) continue;
    } catch {
      continue;
    }
    if (process.platform === 'win32' && candidate.toLowerCase().endsWith('.cmd')) {
      try {
        const content = readFileSync(candidate, 'utf8');
        const match = /node_modules[\\/][^"\r\n]+?\.exe/i.exec(content);
        if (match) {
          const exePath = path.join(path.dirname(candidate), match[0]);
          if (existsSync(exePath)) return exePath;
        }
      } catch {
        // не удалось развернуть .cmd
      }
      continue;
    }
    return candidate;
  }
  return null;
}

interface OpencodeServerHandle {
  baseUrl: string;
  authHeader: string;
  events: Array<Record<string, any>>;
  stop: () => Promise<void>;
  request: (
    method: string,
    endpoint: string,
    body?: unknown,
  ) => Promise<{ status: number; body: any }>;
  waitForEvent: (
    predicate: (event: Record<string, any>) => boolean,
    fromIndex: number,
    timeoutMs?: number,
  ) => Promise<Record<string, any> | null>;
}

async function startOpencodeServer(
  bin: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<OpencodeServerHandle> {
  const child: ChildProcess = spawn(
    bin,
    ['serve', '--hostname', '127.0.0.1', '--port', '0'],
    {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  let stdout = '';
  let stderrTail = '';
  let exited = false;
  child.once('exit', () => {
    exited = true;
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
  });

  const serverInfo = await new Promise<{ url: string; password: string }>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`opencode serve не запустился: ${stderrTail.slice(-500)}`));
    }, 30000);
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        new Error(
          `opencode serve завершился (${code ?? signal ?? 'unknown'}): ${stderrTail.slice(-500)}`,
        ),
      );
    });
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      const url = /server listening on (https?:\/\/\S+)/i.exec(stdout)?.[1] ?? '';
      const password = /server password (\S+)/i.exec(stdout)?.[1] ?? '';
      if (!settled && url && password) {
        settled = true;
        clearTimeout(timer);
        resolve({ url: url.replace(/\/+$/, ''), password });
      }
    });
  });

  const authHeader = `Basic ${Buffer.from(`opencode:${serverInfo.password}`).toString('base64')}`;
  const events: Array<Record<string, any>> = [];
  const sseController = new AbortController();
  const sseResponse = await fetch(`${serverInfo.url}/api/event`, {
    headers: { Authorization: authHeader, Accept: 'text/event-stream' },
    signal: sseController.signal,
  });
  assert.ok(sseResponse.ok && sseResponse.body, 'SSE OpenCode должен быть доступен');
  void (async () => {
    const reader = sseResponse.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let dataLines: string[] = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = -1;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).replace(/\r$/, '');
          buffer = buffer.slice(newline + 1);
          if (line === '') {
            if (dataLines.length > 0) {
              try {
                events.push(JSON.parse(dataLines.join('\n')));
              } catch {
                // ignore malformed event
              }
              dataLines = [];
            }
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
      }
    } catch {
      // поток закрывается при остановке сервера
    }
  })();

  const request = async (method: string, endpoint: string, body?: unknown) => {
    const response = await fetch(`${serverInfo.url}${endpoint}`, {
      method,
      headers: {
        Authorization: authHeader,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const raw = await response.text();
    let parsed: any = null;
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = raw;
      }
    }
    return { status: response.status, body: parsed };
  };

  const waitForEvent = async (
    predicate: (event: Record<string, any>) => boolean,
    fromIndex: number,
    timeoutMs = 20000,
  ) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (let i = fromIndex; i < events.length; i += 1) {
        if (predicate(events[i])) return events[i];
      }
      await sleep(100);
    }
    return null;
  };

  const stop = async () => {
    sseController.abort();
    if (!exited) {
      try {
        child.kill();
      } catch {
        // ignore
      }
      await Promise.race([
        new Promise<void>((resolve) => {
          if (exited) resolve();
          else child.once('exit', () => resolve());
        }),
        sleep(3000),
      ]);
    }
    if (!exited) {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      await sleep(200);
    }
  };

  return {
    baseUrl: serverInfo.url,
    authHeader,
    events,
    request,
    waitForEvent,
    stop,
  };
}

async function runShell(server: OpencodeServerHandle, sessionId: string, command: string) {
  const fromIndex = server.events.length;
  const response = await server.request(
    'POST',
    `/api/session/${encodeURIComponent(sessionId)}/shell`,
    { command },
  );
  assert.equal(response.status, 204, 'POST /shell должен вернуть 204');
  const ended = await server.waitForEvent(
    (event) =>
      event.type === 'session.shell.ended' &&
      event.data?.sessionID === sessionId &&
      typeof event.data?.shell?.id === 'string',
    fromIndex,
  );
  assert.ok(ended, `не дождались session.shell.ended для команды: ${command}`);
  const output = ended.data.output;
  return {
    cwd: ended.data.shell.cwd as string,
    output:
      typeof output === 'string' ? output : typeof output?.output === 'string' ? output.output : '',
  };
}

test('opencode-session-location: нормализация, сравнение и извлечение location.directory', () => {
  assert.equal(normalizeSessionDirectory(''), null);
  assert.equal(normalizeSessionDirectory('   '), null);
  assert.ok(isSameSessionDirectory('C:/Work/Main', 'c:\\work\\main'));
  assert.ok(!isSameSessionDirectory('C:/Work/Main', 'C:/Work/Main/data/worktrees/s1'));
  assert.equal(
    extractOpencodeSessionDirectory({
      data: { location: { directory: 'C:/Work/Main/data/worktrees/s1' } },
    }),
    'C:/Work/Main/data/worktrees/s1',
  );
  assert.equal(
    extractOpencodeSessionDirectory({ location: { directory: 'C:/Work/Main' } }),
    'C:/Work/Main',
  );
  assert.equal(extractOpencodeSessionDirectory({ data: {} }), null);
  assert.equal(extractOpencodeSessionDirectory(null), null);
});

test('OpencodeService.prepareEnvironment выставляет PWD/INIT_CWD/OPENCODE_WORKDIR в каталог прогона', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dev-brain-opencode-env-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  });
  const projectDir = path.join(root, 'data', 'worktrees', 's1');
  const dataDir = path.join(root, 'data', 'opencode-data');
  await mkdir(projectDir, { recursive: true });
  const config = new ConfigService({ DATA_DIR: dataDir });
  const presets = new HarnessPresetsService(config);
  const service = new OpencodeService(config, presets);
  const prepared = await (
    service as unknown as {
      prepareEnvironment(
        projectPath: string,
        options?: { config?: Record<string, unknown>; configPath?: string; warmLocalModels?: boolean },
      ): Promise<{ configPath: string; env: NodeJS.ProcessEnv }>;
    }
  ).prepareEnvironment(projectDir, {
    config: { $schema: 'https://opencode.ai/config.json', mcp: {} },
    configPath: path.join(root, 'opencode.json'),
    warmLocalModels: false,
  });
  assert.ok(isSameSessionDirectory(prepared.env.PWD, projectDir));
  assert.ok(isSameSessionDirectory(prepared.env.INIT_CWD, projectDir));
  assert.ok(isSameSessionDirectory(prepared.env.OPENCODE_WORKDIR, projectDir));
  // Наследованные из процесса сервера cwd-переменные не должны протекать в прогон.
  assert.notEqual(prepared.env.PWD, process.env.PWD);
});

test('worktree-прогон: сессия OpenCode из основного каталога переносится в worktree, shell и правки файлов идут в worktree', async (t) => {
  const bin = findOpencodeBinary();
  if (!bin) {
    t.skip('opencode binary не найден — интеграционный тест каталога сессии пропущен');
    return;
  }

  const root = await mkdtemp(path.join(os.tmpdir(), 'dev-brain-opencode-cwd-'));
  const mainDir = path.join(root, 'main');
  const worktreeDir = path.join(root, 'worktree');
  const tmpDir = path.join(root, 'tmp');
  const dataDir = path.join(root, 'data');
  const stateDir = path.join(root, 'state');
  const configDir = path.join(root, 'config');
  const cacheDir = path.join(root, 'cache');
  const appDataDir = path.join(root, 'appdata');
  const localAppDataDir = path.join(root, 'localappdata');
  for (const dir of [
    mainDir,
    worktreeDir,
    tmpDir,
    dataDir,
    stateDir,
    configDir,
    cacheDir,
    appDataDir,
    localAppDataDir,
  ]) {
    await mkdir(dir, { recursive: true });
  }
  const configPath = path.join(root, 'opencode.json');
  await writeFile(
    configPath,
    JSON.stringify({ $schema: 'https://opencode.ai/config.json', mcp: {} }),
    'utf8',
  );
  const baseEnv: NodeJS.ProcessEnv = {
    ...process.env,
    OPENCODE_CONFIG: configPath,
    TMP: tmpDir,
    TEMP: tmpDir,
    TMPDIR: tmpDir,
    XDG_CACHE_HOME: cacheDir,
    XDG_DATA_HOME: dataDir,
    XDG_STATE_HOME: stateDir,
    XDG_CONFIG_HOME: configDir,
    APPDATA: appDataDir,
    LOCALAPPDATA: localAppDataDir,
  };
  let activeServer: OpencodeServerHandle | null = null;
  t.after(async () => {
    await activeServer?.stop().catch(() => undefined);
    await sleep(200);
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  });

  // 1. Первый прогон — в основном каталоге (например, причёсывание задачи).
  const mainServer = await startOpencodeServer(bin, mainDir, {
    ...baseEnv,
    PWD: mainDir,
    INIT_CWD: mainDir,
  });
  activeServer = mainServer;
  let sessionId = '';
  try {
    const created = await mainServer.request('POST', '/api/session', {
      location: { directory: mainDir },
    });
    assert.equal(created.status, 200);
    sessionId = created.body?.data?.id ?? created.body?.id;
    assert.ok(sessionId, 'OpenCode должен вернуть id сессии');
    assert.ok(
      isSameSessionDirectory(extractOpencodeSessionDirectory(created.body), mainDir),
      'первая сессия создана в основном каталоге',
    );
    const pwdInMain = await runShell(
      mainServer,
      sessionId,
      'node -e "console.log(process.cwd())"',
    );
    assert.ok(isSameSessionDirectory(pwdInMain.output.trim(), mainDir));
  } finally {
    await mainServer.stop();
    activeServer = null;
  }

  // 2. Второй прогон — в worktree (новый процесс opencode serve с тем же хранилищем).
  const worktreeServer = await startOpencodeServer(bin, worktreeDir, {
    ...baseEnv,
    PWD: worktreeDir,
    INIT_CWD: worktreeDir,
  });
  activeServer = worktreeServer;
  try {
    const beforeMove = await worktreeServer.request(
      'GET',
      `/api/session/${encodeURIComponent(sessionId)}`,
    );
    assert.equal(beforeMove.status, 200);
    assert.ok(
      isSameSessionDirectory(extractOpencodeSessionDirectory(beforeMove.body), mainDir),
      'OpenCode хранит сессию привязанной к старому каталогу до переноса',
    );

    const moved = await worktreeServer.request(
      'POST',
      `/api/session/${encodeURIComponent(sessionId)}/move`,
      { directory: worktreeDir },
    );
    assert.equal(moved.status, 204, 'POST /move должен вернуть 204');
    const afterMove = await worktreeServer.request(
      'GET',
      `/api/session/${encodeURIComponent(sessionId)}`,
    );
    assert.ok(
      isSameSessionDirectory(extractOpencodeSessionDirectory(afterMove.body), worktreeDir),
      'после move location.directory указывает на worktree',
    );

    // shell печатает cwd внутри worktree.
    const pwdInWorktree = await runShell(
      worktreeServer,
      sessionId,
      'node -e "console.log(process.cwd())"',
    );
    assert.ok(
      isSameSessionDirectory(pwdInWorktree.cwd, worktreeDir),
      `shell.cwd должен быть в worktree, получен ${pwdInWorktree.cwd}`,
    );
    assert.ok(
      isSameSessionDirectory(pwdInWorktree.output.trim(), worktreeDir),
      `shell напечатал cwd ${pwdInWorktree.output.trim()} вместо ${worktreeDir}`,
    );

    // Правка файла агентом (shell-инструмент) попадает в worktree, а не в основную папку.
    const writeResult = await runShell(
      worktreeServer,
      sessionId,
      'node -e "require(\'fs\').writeFileSync(\'agent-edit.txt\', \'worktree\')"',
    );
    assert.ok(isSameSessionDirectory(writeResult.cwd, worktreeDir));
    assert.ok(
      existsSync(path.join(worktreeDir, 'agent-edit.txt')),
      'файл, созданный инструментом, должен быть в worktree',
    );
    assert.ok(
      !existsSync(path.join(mainDir, 'agent-edit.txt')),
      'файл не должен создаваться в основном каталоге',
    );
  } finally {
    await worktreeServer.stop();
    activeServer = null;
  }
});
