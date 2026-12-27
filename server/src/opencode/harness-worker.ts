import 'reflect-metadata';
import { appendFileSync, writeFileSync, readFileSync, renameSync } from 'fs';
import * as path from 'path';
import { ConfigService } from '@nestjs/config';
import { HarnessPresetsService } from '../harness/harness-presets.service';
import { OpencodeService } from './opencode.service';
import type { OpencodeResult } from './opencode.types';
import type { HarnessJob, HarnessLogEvent } from './harness-runner.types';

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
const pidPath = path.join(runDir, 'worker.pid');

let seq = 0;
let job: HarnessJob | undefined;

const writeEvent = (event: HarnessLogEvent) => {
  seq += 1;
  try {
    appendFileSync(eventsPath, JSON.stringify({ seq, ts: Date.now(), event }) + '\n', 'utf8');
  } catch {
    // ignore
  }
};

const writeResult = (result: OpencodeResult) => {
  const tmpPath = `${resultPath}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(result, null, 2), 'utf8');
  renameSync(tmpPath, resultPath);
};

const failResult = (message: string): OpencodeResult => ({
  text: '',
  reasoning: '',
  sessionId: job?.opencodeSessionId ?? null,
  actions: [],
  timeline: [],
  usage: null,
  steps: 0,
  files: [],
  error: message,
});

const main = async () => {
  const parsed = JSON.parse(readFileSync(jobPath, 'utf8')) as HarnessJob;
  job = parsed;
  writeFileSync(pidPath, String(process.pid), 'utf8');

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

  const result = await opencode.run(parsed.projectPath, parsed.prompt, {
    sessionId: parsed.opencodeSessionId ?? null,
    model: parsed.model ?? null,
    onEvent: (event) => writeEvent(event),
    onSessionId: (sessionId) => writeEvent({ type: 'session', sessionId }),
  });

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
