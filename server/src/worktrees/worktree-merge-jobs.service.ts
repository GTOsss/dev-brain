import { Injectable } from '@nestjs/common';
import { spawn } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import { existsSync } from 'fs';
import { promises as fs } from 'fs';
import * as path from 'path';
import { HarnessPresetsService } from '../harness/harness-presets.service';
import {
  MergeJobError,
  isPidAlive,
  isTerminalStage,
  readJsonFile,
  recoverInterruptedJob,
  writeJsonAtomic,
} from './worktree-merge.engine';
import { ConflictStore } from './worktree-conflict';
import type {
  MergeProjectLock,
  SessionWorktree,
  WorktreeConflictState,
  WorktreeMergeBatch,
  WorktreeMergeJob,
} from './worktree.types';

export interface StartMergeJobInput {
  sessionId: string;
  projectId?: string | null;
  projectPath: string;
  worktree: SessionWorktree;
  commitMessage: string;
  mode?: 'merge' | 'complete';
  conflictId?: string | null;
  expectedHead?: string | null;
}

const LOCK_TTL_MS = 15 * 60 * 1000;
const POLL_INTERVAL_MS = 100;
const MISSING_JOB_GRACE_MS = 5000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Хранит задания detached-мержа в `<DATA_DIR>/merge-jobs/<projectKey>/`:
 *   <jobId>.json — журнал-job (атомарная запись через temp+rename);
 *   lock.json    — mutex проекта (`jobId`, `pid`, время).
 *
 * Worker (`merge-worker.ts`) правит job-файл сам; сервер только запускает его,
 * ждёт завершения и восстанавливает прерванные задания.
 */
@Injectable()
export class WorktreeMergeJobsService {
  constructor(private readonly harnessPresets: HarnessPresetsService) {}

  private jobsRoot(): string {
    return path.join(this.harnessPresets.getDataDir(), 'merge-jobs');
  }

  projectKey(projectPath: string): string {
    const resolved = path.resolve(projectPath);
    return createHash('sha1').update(resolved).digest('hex').slice(0, 16);
  }

  projectDir(projectPath: string): string {
    return path.join(this.jobsRoot(), this.projectKey(projectPath));
  }

  lockPath(projectPath: string): string {
    return path.join(this.projectDir(projectPath), 'lock.json');
  }

  jobPath(projectPath: string, jobId: string): string {
    return path.join(this.projectDir(projectPath), `${jobId}.json`);
  }

  batchesRoot(): string {
    return path.join(this.harnessPresets.getDataDir(), 'merge-batches');
  }

  batchProjectDir(projectPath: string): string {
    return path.join(this.batchesRoot(), this.projectKey(projectPath));
  }

  batchPath(projectPath: string, batchId: string): string {
    return path.join(this.batchProjectDir(projectPath), `${batchId}.json`);
  }

  async readBatch(projectPath: string, batchId: string): Promise<WorktreeMergeBatch | null> {
    if (!batchId || !/^[A-Za-z0-9._-]+$/.test(batchId)) return null;
    return readJsonFile<WorktreeMergeBatch>(this.batchPath(projectPath, batchId));
  }

  async writeBatch(batch: WorktreeMergeBatch): Promise<void> {
    const dir = this.batchProjectDir(batch.projectPath);
    await fs.mkdir(dir, { recursive: true });
    await writeJsonAtomic(this.batchPath(batch.projectPath, batch.batchId), batch);
  }

  async listBatches(projectPath: string): Promise<WorktreeMergeBatch[]> {
    const dir = this.batchProjectDir(projectPath);
    let entries: string[];
    try {
      entries = await fs.readdir(dir);
    } catch {
      return [];
    }
    const batches: WorktreeMergeBatch[] = [];
    for (const name of entries) {
      if (!name.endsWith('.json') || name.startsWith('.')) continue;
      const batch = await readJsonFile<WorktreeMergeBatch>(path.join(dir, name));
      if (batch?.batchId) batches.push(batch);
    }
    batches.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    return batches;
  }

  conflictStore(): ConflictStore {
    return new ConflictStore(path.join(this.harnessPresets.getDataDir(), 'merge-conflicts'));
  }

  readConflict(projectPath: string, conflictId: string): Promise<WorktreeConflictState | null> {
    return this.conflictStore().read(projectPath, conflictId);
  }

  saveConflict(state: WorktreeConflictState): Promise<void> {
    return this.conflictStore().save(state);
  }

  listConflicts(projectPath: string): Promise<WorktreeConflictState[]> {
    return this.conflictStore().list(projectPath);
  }

  findConflictBySession(
    projectPath: string,
    sessionId: string,
  ): Promise<WorktreeConflictState | null> {
    return this.conflictStore().findBySession(projectPath, sessionId);
  }

  findConflictByProject(projectPath: string): Promise<WorktreeConflictState | null> {
    return this.conflictStore().findByProject(projectPath);
  }

  removeConflict(projectPath: string, conflictId: string): Promise<void> {
    return this.conflictStore().remove(projectPath, conflictId);
  }

  removeConflictsForSession(projectPath: string, sessionId: string): Promise<void> {
    return this.conflictStore().removeForSession(projectPath, sessionId);
  }

  async readLock(projectPath: string): Promise<MergeProjectLock | null> {
    return readJsonFile<MergeProjectLock>(this.lockPath(projectPath));
  }

  private async writeLock(projectPath: string, lock: MergeProjectLock): Promise<void> {
    await writeJsonAtomic(this.lockPath(projectPath), lock);
  }

  async readJob(projectPath: string, jobId: string): Promise<WorktreeMergeJob | null> {
    return readJsonFile<WorktreeMergeJob>(this.jobPath(projectPath, jobId));
  }

  async writeJob(projectPath: string, job: WorktreeMergeJob): Promise<void> {
    await writeJsonAtomic(this.jobPath(projectPath, job.jobId), job);
  }

  async listJobs(projectPath: string): Promise<WorktreeMergeJob[]> {
    const dir = this.projectDir(projectPath);
    let entries: string[];
    try {
      entries = await fs.readdir(dir);
    } catch {
      return [];
    }
    const jobs: WorktreeMergeJob[] = [];
    for (const name of entries) {
      if (!name.endsWith('.json') || name === 'lock.json' || name.startsWith('.')) continue;
      const job = await readJsonFile<WorktreeMergeJob>(path.join(dir, name));
      if (job?.jobId) jobs.push(job);
    }
    jobs.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    return jobs;
  }

  private async lockIsActive(
    projectPath: string,
    lock: MergeProjectLock,
  ): Promise<{ active: boolean; job: WorktreeMergeJob | null }> {
    const job = await this.readJob(projectPath, lock.jobId);
    const age = Date.now() - (Date.parse(lock.updatedAt || lock.createdAt) || 0);
    if (!job) {
      // Lock только что создан, job-файл пишется следом — не считаем его stale,
      // пока процесс-владелец жив (иначе второй запрос украдёт mutex).
      const pid = lock.pid || 0;
      const alive = pid > 0 && isPidAlive(pid);
      return { active: alive && age <= 10000, job: null };
    }
    if (isTerminalStage(job.stage)) return { active: false, job };
    const pid = lock.pid || job.workerPid || 0;
    const alive = pid > 0 && isPidAlive(pid);
    if (!alive) return { active: false, job };
    if (age > LOCK_TTL_MS && !job.workerPid) return { active: false, job };
    return { active: true, job };
  }

  private async removeLockIfMatches(projectPath: string, jobId: string): Promise<void> {
    const lock = await this.readLock(projectPath);
    if (!lock || lock.jobId === jobId) {
      await fs.rm(this.lockPath(projectPath), { force: true }).catch(() => undefined);
    }
  }

  private async acquireLock(
    projectPath: string,
    jobId: string,
    sessionId: string,
  ): Promise<void> {
    const resolvedProjectPath = path.resolve(projectPath);
    const dir = this.projectDir(resolvedProjectPath);
    await fs.mkdir(dir, { recursive: true });
    const lockFile = this.lockPath(resolvedProjectPath);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const now = new Date().toISOString();
      const lock: MergeProjectLock = {
        jobId,
        sessionId,
        projectPath: resolvedProjectPath,
        pid: process.pid,
        createdAt: now,
        updatedAt: now,
      };
      try {
        const handle = await fs.open(lockFile, 'wx');
        try {
          await handle.writeFile(JSON.stringify(lock, null, 2), 'utf8');
        } finally {
          await handle.close();
        }
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'EEXIST') throw error;
        const existing = await this.readLock(resolvedProjectPath);
        if (!existing) continue;
        const state = await this.lockIsActive(resolvedProjectPath, existing);
        if (state.active) {
          throw new MergeJobError(
            'MERGE_IN_PROGRESS',
            `В проекте уже выполняется вмерживание ветки ${state.job?.branch ?? existing.jobId} (job ${existing.jobId}). Дождитесь его завершения`,
            {
              details: {
                jobId: existing.jobId,
                sessionId: existing.sessionId,
                branch: state.job?.branch ?? null,
              },
              stage: 'prepared',
              recoverable: true,
              jobId: existing.jobId,
            },
          );
        }
        // Stale lock: неактуальный job/процесс — подчищаем.
        const latest = await this.readLock(resolvedProjectPath);
        if (latest && latest.jobId === existing.jobId) {
          await fs.rm(lockFile, { force: true }).catch(() => undefined);
        }
      }
    }
    throw new MergeJobError(
      'MERGE_IN_PROGRESS',
      'Не удалось захватить блокировку мержа проекта: попробуйте ещё раз',
      { stage: 'prepared', recoverable: true },
    );
  }

  async updateLockPid(projectPath: string, jobId: string, pid: number): Promise<void> {
    const lock = await this.readLock(projectPath);
    if (!lock || lock.jobId !== jobId) return;
    await this.writeLock(projectPath, {
      ...lock,
      pid,
      updatedAt: new Date().toISOString(),
    });
  }

  async releaseLock(projectPath: string, jobId: string): Promise<void> {
    await this.removeLockIfMatches(projectPath, jobId);
  }

  private resolveWorkerArgs(jobPath: string): { nodeArgs: string[]; env: NodeJS.ProcessEnv } {
    const jsEntry = path.join(__dirname, 'merge-worker.js');
    if (existsSync(jsEntry)) {
      return { nodeArgs: [jsEntry, jobPath], env: process.env };
    }
    const tsEntry = path.join(__dirname, 'merge-worker.ts');
    const register = require.resolve('ts-node/register/transpile-only');
    const tsconfig = path.resolve(__dirname, '../../tsconfig.json');
    return {
      nodeArgs: ['-r', register, tsEntry, jobPath],
      env: {
        ...process.env,
        TS_NODE_TRANSPILE_ONLY: 'true',
        ...(existsSync(tsconfig) ? { TS_NODE_PROJECT: tsconfig } : {}),
      },
    };
  }

  async startJob(input: StartMergeJobInput): Promise<WorktreeMergeJob> {
    const projectPath = path.resolve(input.projectPath);
    const now = new Date().toISOString();
    const jobId = `job-${Date.now()}-${randomUUID().slice(0, 8)}`;
    await this.acquireLock(projectPath, jobId, input.sessionId);

    const job: WorktreeMergeJob = {
      jobId,
      sessionId: input.sessionId,
      projectPath,
      projectId: input.projectId ?? null,
      branch: input.worktree.branch,
      baseBranch: input.worktree.baseBranch ?? null,
      commitMessage: input.commitMessage,
      worktreePath: input.worktree.path ?? null,
      expectedHead: input.expectedHead ?? null,
      newCommit: null,
      stashRef: null,
      stashMessage: null,
      committedChanges: false,
      fallback: null,
      stage: 'prepared',
      createdAt: now,
      updatedAt: now,
      workerPid: null,
      steps: [{ stage: 'prepared', at: now, detail: 'created' }],
      result: null,
      error: null,
      mode: input.mode ?? 'merge',
      conflictId: input.conflictId ?? null,
      baseSnapshot: input.worktree.baseSnapshot ?? null,
      workingTree: null,
    };

    const filePath = this.jobPath(projectPath, jobId);
    try {
      await this.writeJob(projectPath, job);
      const { nodeArgs, env } = this.resolveWorkerArgs(filePath);
      const cwd = existsSync(projectPath) ? projectPath : process.cwd();
      const child = spawn(process.execPath, nodeArgs, {
        cwd,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env,
      });
      child.unref();
      if (child.pid) {
        await this.updateLockPid(projectPath, jobId, child.pid);
      }
    } catch (error) {
      await this.releaseLock(projectPath, jobId);
      const message = error instanceof Error ? error.message : String(error);
      const errorBody = {
        code: 'GIT_ERROR' as const,
        message: `Не удалось запустить worker мержа: ${message}`,
        stage: 'prepared',
        recoverable: true,
        jobId,
      };
      const failedJob: WorktreeMergeJob = {
        ...job,
        stage: 'failed',
        error: errorBody,
        updatedAt: new Date().toISOString(),
      };
      await this.writeJob(projectPath, failedJob).catch(() => undefined);
      throw new MergeJobError('GIT_ERROR', errorBody.message, {
        stage: 'prepared',
        recoverable: true,
        jobId,
      });
    }
    return job;
  }

  /**
   * Активен ли ещё job, файл которого временно пропал: есть lock на этот jobId
   * с живым владельцем (или lock создан только что), либо job был создан/прочитан
   * в пределах grace-периода. Такой пропажой может быть короткое окно `rename`
   * или `git stash` (job-файл исчезает и возвращается).
   */
  private async missingJobIsTransient(
    projectPath: string,
    jobId: string,
    now: number,
    missingSince: number,
    lastSeenAt: number | null,
  ): Promise<boolean> {
    if (now - missingSince >= MISSING_JOB_GRACE_MS) return false;
    const lock = await this.readLock(projectPath);
    if (lock?.jobId === jobId) {
      const pid = lock.pid || 0;
      const alive = pid > 0 && isPidAlive(pid);
      const lockAge = now - (Date.parse(lock.updatedAt || lock.createdAt) || 0);
      if (alive && lockAge <= LOCK_TTL_MS) return true;
      if (lockAge <= MISSING_JOB_GRACE_MS) return true;
    }
    const createdMatch = /^job-(\d+)-/.exec(jobId);
    const createdAt = createdMatch ? Number(createdMatch[1]) : NaN;
    if (Number.isFinite(createdAt) && now - createdAt <= MISSING_JOB_GRACE_MS) return true;
    if (lastSeenAt !== null && now - lastSeenAt <= MISSING_JOB_GRACE_MS) return true;
    return false;
  }

  async waitForJob(projectPath: string, jobId: string): Promise<WorktreeMergeJob> {
    const resolved = path.resolve(projectPath);
    let missingSince: number | null = null;
    let lastSeenAt: number | null = null;
    for (;;) {
      const job = await this.readJob(resolved, jobId);
      if (!job) {
        const now = Date.now();
        if (missingSince === null) missingSince = now;
        if (
          await this.missingJobIsTransient(resolved, jobId, now, missingSince, lastSeenAt)
        ) {
          await sleep(POLL_INTERVAL_MS);
          continue;
        }
        throw new MergeJobError('NOT_FOUND', `merge-job не найден: ${jobId}`, {
          stage: 'prepared',
          recoverable: false,
          jobId,
        });
      }
      missingSince = null;
      lastSeenAt = Date.now();
      if (isTerminalStage(job.stage)) {
        // Даём worker'у короткий шанс выйти после записи финальной стадии
        // (особенно на Windows, где живой cwd мешает удалить каталог).
        const terminalLock = await this.readLock(resolved);
        const terminalPid =
          job.workerPid ?? (terminalLock?.jobId === jobId ? terminalLock.pid : null);
        if (terminalPid && terminalPid !== process.pid && isPidAlive(terminalPid)) {
          const deadline = Date.now() + 2000;
          while (Date.now() < deadline && isPidAlive(terminalPid)) {
            await sleep(20);
          }
        }
        await this.releaseLock(resolved, jobId);
        return job;
      }
      const lock = await this.readLock(resolved);
      const pid = (lock?.jobId === jobId ? lock.pid : null) ?? job.workerPid;
      if (pid && isPidAlive(pid)) {
        await sleep(POLL_INTERVAL_MS);
        continue;
      }
      if (!pid) {
        const age = Date.now() - (Date.parse(job.updatedAt || job.createdAt) || 0);
        if (age < 3000) {
          await sleep(POLL_INTERVAL_MS);
          continue;
        }
      }
      const recovered = await recoverInterruptedJob(
        job,
        async (state) => this.writeJob(resolved, state),
        { log: true, dataDir: this.harnessPresets.getDataDir() },
      );
      if (isTerminalStage(recovered.stage)) {
        await this.releaseLock(resolved, jobId);
      }
      return recovered;
    }
  }

  /**
   * Подчищает/дозавершает незавершённые job'ы проекта.
   * Если worker ещё жив: при `waitAlive` ждёт его, иначе пропускает (для GET merge-status).
   */
  async recoverProjectJobs(
    projectPath: string,
    options: { waitAlive?: boolean } = {},
  ): Promise<WorktreeMergeJob[]> {
    const resolved = path.resolve(projectPath);
    const jobs = await this.listJobs(resolved);
    const lock = await this.readLock(resolved);
    const recovered: WorktreeMergeJob[] = [];
    for (const job of jobs) {
      if (isTerminalStage(job.stage)) {
        if (lock?.jobId === job.jobId) await this.releaseLock(resolved, job.jobId);
        if (job.result?.merged) recovered.push(job);
        continue;
      }
      const pid = job.workerPid ?? (lock?.jobId === job.jobId ? lock.pid : null);
      const alive = Boolean(pid && isPidAlive(pid));
      if (alive) {
        if (!options.waitAlive) continue;
        const final = await this.waitForJob(resolved, job.jobId);
        recovered.push(final);
        continue;
      }
      // Окно после spawn до записи workerPid: API мог умереть, а worker ещё
      // стартует. Даём короткий шанс появиться его PID, прежде чем откатывать.
      if (!job.workerPid) {
        await sleep(300);
        const fresh = await this.readJob(resolved, job.jobId);
        const freshLock = await this.readLock(resolved);
        const freshPid =
          fresh?.workerPid ?? (freshLock?.jobId === job.jobId ? freshLock.pid : null);
        if (fresh && freshPid && isPidAlive(freshPid)) {
          if (!options.waitAlive) continue;
          const final = await this.waitForJob(resolved, job.jobId);
          recovered.push(final);
          continue;
        }
        if (fresh) {
          const final = await recoverInterruptedJob(
            fresh,
            async (state) => this.writeJob(resolved, state),
            { log: true, dataDir: this.harnessPresets.getDataDir() },
          );
          if (isTerminalStage(final.stage)) {
            await this.releaseLock(resolved, job.jobId);
          }
          recovered.push(final);
          continue;
        }
      }
      const final = await recoverInterruptedJob(
        job,
        async (state) => this.writeJob(resolved, state),
        { log: true, dataDir: this.harnessPresets.getDataDir() },
      );
      if (isTerminalStage(final.stage)) {
        await this.releaseLock(resolved, job.jobId);
      }
      recovered.push(final);
    }

    // Подчищаем lock, если он ссылается на завершённый/пропавший job или
    // процесс-владелец мёртв (но не трогаем только что созданный lock).
    const latestLock = await this.readLock(resolved);
    if (latestLock) {
      const state = await this.lockIsActive(resolved, latestLock);
      if (!state.active) {
        await this.removeLockIfMatches(resolved, latestLock.jobId);
      }
    }
    return recovered;
  }

  /**
   * Возвращает активный (незавершённый, с живым worker) job проекта.
   * Неактуальный lock подчищает.
   */
  async getActiveJob(projectPath: string): Promise<WorktreeMergeJob | null> {
    const resolved = path.resolve(projectPath);
    const lock = await this.readLock(resolved);
    if (!lock) return null;
    const state = await this.lockIsActive(resolved, lock);
    if (state.active) {
      if (state.job) return state.job;
      const created = await this.waitForJobFile(resolved, lock.jobId, 3000);
      return created;
    }
    if (!state.job || isTerminalStage(state.job.stage)) {
      await this.releaseLock(resolved, lock.jobId);
    }
    return null;
  }

  /** Ждёт появления job-файла (нужно для присоединения к только что созданному job'у). */
  async waitForJobFile(
    projectPath: string,
    jobId: string,
    timeoutMs = 3000,
  ): Promise<WorktreeMergeJob | null> {
    const resolved = path.resolve(projectPath);
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const job = await this.readJob(resolved, jobId);
      if (job) return job;
      if (Date.now() >= deadline) return null;
      await sleep(50);
    }
  }

  async getLatestJobForSession(
    projectPath: string,
    sessionId: string,
  ): Promise<WorktreeMergeJob | null> {
    const jobs = (await this.listJobs(projectPath)).filter((job) => job.sessionId === sessionId);
    if (jobs.length === 0) return null;
    const active = jobs.filter((job) => !isTerminalStage(job.stage));
    const pool = active.length > 0 ? active : jobs;
    pool.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return pool[0] ?? null;
  }
}
