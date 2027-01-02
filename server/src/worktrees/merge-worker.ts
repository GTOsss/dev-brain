/**
 * Detached worker squash-мержа worktree.
 *
 * Запускается сервером (`WorktreeMergeJobsService`) отдельным процессом и
 * переживает перезапуск API. Все git-операции выполняются здесь; состояние
 * пишется в job-файл (`<DATA_DIR>/merge-jobs/<projectKey>/<jobId>.json`)
 * атомарно после каждого шага, чтобы прерванную операцию можно было
 * восстановить по журналу.
 */
import { promises as fs } from 'fs';
import * as path from 'path';
import {
  executeConflictCompletion,
  executeMergeJob,
  isTerminalStage,
  readJsonFile,
  writeJsonAtomic,
} from './worktree-merge.engine';
import { conflictStoreFromJobPath } from './worktree-conflict';
import type { MergeProjectLock, WorktreeMergeJob } from './worktree.types';

async function updateLockPid(job: WorktreeMergeJob, pid: number): Promise<void> {
  const lockFile = path.join(path.dirname(process.argv[2]), 'lock.json');
  const lock = await readJsonFile<MergeProjectLock>(lockFile);
  if (!lock || lock.jobId !== job.jobId) return;
  await writeJsonAtomic(lockFile, { ...lock, pid, updatedAt: new Date().toISOString() });
}

async function releaseLock(job: WorktreeMergeJob): Promise<void> {
  const lockFile = path.join(path.dirname(process.argv[2]), 'lock.json');
  const lock = await readJsonFile<MergeProjectLock>(lockFile);
  if (!lock || lock.jobId === job.jobId) {
    await fs.rm(lockFile, { force: true }).catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const jobPath = process.argv[2];
  if (!jobPath) process.exit(2);
  const job = await readJsonFile<WorktreeMergeJob>(jobPath);
  if (!job) process.exit(3);
  if (isTerminalStage(job.stage)) {
    await releaseLock(job);
    return;
  }

  const crashAt = process.env.DEV_BRAIN_MERGE_TEST_CRASH_AT?.trim();
  let crashed = false;

  const initial: WorktreeMergeJob = {
    ...job,
    workerPid: process.pid,
    updatedAt: new Date().toISOString(),
  };
  await writeJsonAtomic(jobPath, initial);
  await updateLockPid(initial, process.pid).catch(() => undefined);

  const delayMs = Number(process.env.DEV_BRAIN_MERGE_TEST_DELAY_MS || '0');
  if (Number.isFinite(delayMs) && delayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(delayMs, 10000)));
  }

  const conflictStore = conflictStoreFromJobPath(jobPath);
  // `<DATA_DIR>/merge-jobs/<projectKey>/<jobId>.json`
  const dataDir = path.resolve(path.dirname(jobPath), '..', '..');
  const onUpdate = async (next: WorktreeMergeJob): Promise<void> => {
    await writeJsonAtomic(jobPath, next);
    if (crashAt && !crashed && next.stage === crashAt) {
      crashed = true;
      process.exit(137);
    }
  };
  const state =
    initial.mode === 'complete'
      ? await executeConflictCompletion(initial, onUpdate, { log: true, conflictStore, dataDir })
      : await executeMergeJob(initial, onUpdate, { log: true, conflictStore, dataDir });

  if (isTerminalStage(state.stage)) {
    await releaseLock(state);
  }
}

void main().catch(async (error) => {
  // Если worker упал до/во время записи журнала, сервер восстановит job по
  // последнему сохранённому состоянию (workerPID уже не жив).
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
