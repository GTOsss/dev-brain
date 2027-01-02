import 'reflect-metadata';
import {
  appendFileSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
} from 'fs';
import * as path from 'path';
import { ConfigService } from '@nestjs/config';
import { HarnessPresetsService } from '../harness/harness-presets.service';
import { OpencodeService } from './opencode.service';
import type {
  OpencodeFormControls,
  OpencodePermissionReply,
  OpencodePermissionRequest,
  OpencodeResult,
} from './opencode.types';
import type {
  HarnessControlRequest,
  HarnessJob,
  HarnessLogEvent,
} from './harness-runner.types';

/**
 * Detached-процесс одного прогона OpenCode.
 *
 * Запускается через harness-launcher (сиротой), поэтому переживает
 * перезапуск NestJS-сервера. Все события прогона пишет в `events.jsonl`,
 * итог — в `result.json` (атомарно, через временный файл). NestJS-сервер
 * (в т.ч. новый, после перезапуска) читает эти файлы и продолжает стримить
 * события в UI и сохраняет результат в БД.
 */

const jobPath = process.argv[2];
if (!jobPath) {
  process.exit(1);
}

const runDir = path.dirname(jobPath);
const eventsPath = path.join(runDir, 'events.jsonl');
const resultPath = path.join(runDir, 'result.json');
const statePath = path.join(runDir, 'state.json');
const pidPath = path.join(runDir, 'worker.pid');
const controlDir = path.join(runDir, 'control');

let formControls: OpencodeFormControls | null = null;
let processingControls = false;
let stopRequested = false;
let stopDispatched = false;
const pendingPermissions = new Map<
  string,
  (reply: OpencodePermissionReply) => void
>();

const waitPermissionReply = (request: OpencodePermissionRequest) =>
  new Promise<OpencodePermissionReply>((resolve) => {
    pendingPermissions.set(request.id, resolve);
  });

const dispatchStop = async () => {
  if (!formControls || stopDispatched) return;
  stopDispatched = true;
  try {
    await formControls.interrupt();
  } catch (error) {
    stopDispatched = false;
    writeEvent({
      type: 'error',
      content: `Не удалось остановить harness: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
};

const pollControls = async () => {
  if (processingControls) return;
  let files: string[];
  try {
    files = readdirSync(controlDir)
      .filter((name) => name.endsWith('.json'))
      .sort();
  } catch {
    return;
  }
  if (files.length === 0) return;
  processingControls = true;
  try {
    for (const file of files) {
      const fullPath = path.join(controlDir, file);
      let request: HarnessControlRequest | null = null;
      try {
        request = JSON.parse(readFileSync(fullPath, 'utf8')) as HarnessControlRequest;
      } catch {
        request = null;
      }
      try {
        unlinkSync(fullPath);
      } catch {
        // файл уже удалён
      }
      if (!request) continue;
      try {
        if (request.type === 'stop') {
          stopRequested = true;
          await dispatchStop();
          continue;
        }
        if (!formControls) continue;
        if (request.type === 'form-reply') {
          await formControls.replyForm(request.formId, request.answer);
        } else if (request.type === 'form-cancel') {
          await formControls.cancelForm(request.formId, request.message);
        } else if (request.type === 'permission-reply') {
          const resolve = pendingPermissions.get(request.requestId);
          if (resolve) {
            pendingPermissions.delete(request.requestId);
            resolve({
              decision: request.decision,
              ...(request.message ? { message: request.message } : {}),
            });
          }
        }
      } catch (error) {
        // Ошибка отправки ответа не должна ронять прогон; форма остаётся в UI.
        if (request.type !== 'permission-reply' && request.type !== 'stop') {
          writeEvent({
            type: 'formError',
            content: error instanceof Error ? error.message : String(error),
            formId: request.formId,
          });
        }
      }
    }
  } finally {
    processingControls = false;
  }
};

let seq = 0;
let job: HarnessJob | undefined;
let opencodeSessionId: string | null = null;

const writeEvent = (event: HarnessLogEvent) => {
  seq += 1;
  try {
    appendFileSync(eventsPath, JSON.stringify({ seq, ts: Date.now(), event }) + '\n', 'utf8');
  } catch {
    // ignore
  }
};

const writeState = () => {
  try {
    const tmpPath = `${statePath}.tmp`;
    writeFileSync(
      tmpPath,
      JSON.stringify({ opencodeSessionId, updatedAt: Date.now() }, null, 2),
      'utf8',
    );
    renameSync(tmpPath, statePath);
  } catch {
    // ignore
  }
};

const writeResult = (result: OpencodeResult) => {
  const tmpPath = `${resultPath}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(result, null, 2), 'utf8');
  renameSync(tmpPath, resultPath);
};

let runStartedAt: number | null = null;

const failResult = (message: string): OpencodeResult => ({
  text: '',
  reasoning: '',
  sessionId: opencodeSessionId,
  actions: [],
  timeline: [],
  usage: null,
  steps: 0,
  files: [],
  contextUsage: null,
  startedAt: runStartedAt,
  finishedAt: Date.now(),
  error: message,
});

const main = async () => {
  const parsed = JSON.parse(readFileSync(jobPath, 'utf8')) as HarnessJob;
  job = parsed;
  opencodeSessionId = parsed.opencodeSessionId ?? null;
  writeState();
  writeFileSync(pidPath, String(process.pid), 'utf8');
  writeEvent({
    type: 'diagnostic',
    content:
      `harness-worker: cwd=${process.cwd()}; PWD=${process.env.PWD ?? '—'}; ` +
      `INIT_CWD=${process.env.INIT_CWD ?? '—'}; job.projectPath=${parsed.projectPath}; ` +
      `job.opencodeSessionId=${parsed.opencodeSessionId ?? '—'}`,
    details: {
      stage: 'worker-start',
      workerCwd: process.cwd(),
      envPwd: process.env.PWD ?? null,
      envInitCwd: process.env.INIT_CWD ?? null,
      projectPath: parsed.projectPath,
      opencodeSessionId: parsed.opencodeSessionId,
    },
  });

  const cfg = parsed.config ?? ({} as HarnessJob['config']);
  if (cfg.dataDir) process.env.DATA_DIR = cfg.dataDir;
  if (cfg.opencodeBin !== undefined && cfg.opencodeBin !== null) {
    process.env.OPENCODE_BIN = cfg.opencodeBin;
  }
  if (cfg.opencodeMcp !== undefined && cfg.opencodeMcp !== null) {
    process.env.OPENCODE_MCP = cfg.opencodeMcp;
  }
  if (cfg.opencodeAgent !== undefined && cfg.opencodeAgent !== null) {
    process.env.OPENCODE_AGENT = cfg.opencodeAgent;
  }
  if (cfg.opencodeModel !== undefined && cfg.opencodeModel !== null) {
    process.env.OPENCODE_MODEL = cfg.opencodeModel;
  }

  const config = new ConfigService();
  const presets = new HarnessPresetsService(config);
  const opencode = new OpencodeService(config, presets);

  const controlTimer = setInterval(() => {
    void pollControls();
  }, 120);
  controlTimer.unref?.();

  let result: OpencodeResult;
  try {
    result = await opencode.run(parsed.projectPath, parsed.prompt, {
      sessionId: parsed.opencodeSessionId ?? null,
      appSessionId: parsed.sessionId ?? null,
      cliApiUrl: process.env.DEV_BRAIN_API_URL ?? null,
      cliToken: process.env.DEV_BRAIN_TOKEN ?? null,
      model: parsed.model ?? null,
      safeMode: parsed.safeMode === true,
      roMode: parsed.roMode === true,
      projectRoot: parsed.projectRoot ?? parsed.projectPath ?? null,
      ...(parsed.files && parsed.files.length > 0 ? { files: parsed.files } : {}),
      onEvent: (event) => {
        if (event.type === 'runStarted' && typeof event.startedAt === 'number') {
          runStartedAt = event.startedAt;
        }
        writeEvent(event);
      },
      onSessionId: (sessionId) => {
        opencodeSessionId = sessionId;
        writeEvent({ type: 'session', sessionId });
        writeState();
      },
      onReady: (controls) => {
        formControls = controls;
        if (stopRequested) void dispatchStop();
        void pollControls();
      },
      ...(parsed.safeMode
        ? {
            onPermissionRequest: async (request: OpencodePermissionRequest) => {
              writeEvent({
                type: 'permission',
                content: request.action || 'action',
                permission: request,
              });
              return waitPermissionReply(request);
            },
          }
        : {}),
    });
  } finally {
    clearInterval(controlTimer);
  }

  if (result.sessionId) {
    opencodeSessionId = result.sessionId;
    writeState();
  }
  writeResult(result);
};

let finished = false;

const handleFatal = (message: string) => {
  if (finished) return;
  finished = true;
  try {
    writeResult(failResult(message));
  } catch {
    // ignore
  }
  process.exit(1);
};

process.on('uncaughtException', (error) => {
  handleFatal(error instanceof Error ? error.message : String(error));
});
process.on('unhandledRejection', (reason) => {
  handleFatal(reason instanceof Error ? reason.message : String(reason));
});

void main()
  .then(() => {
    if (finished) return;
    finished = true;
    process.exit(0);
  })
  .catch((error) => {
    handleFatal(error instanceof Error ? error.message : String(error));
  });
