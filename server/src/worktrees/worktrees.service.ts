import { BadRequestException, Injectable } from '@nestjs/common';
import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as path from 'path';
import { HarnessPresetsService } from '../harness/harness-presets.service';
import type {
  SessionWorktree,
  WorktreeCreateInput,
  WorktreeMergeInput,
  WorktreeMergeResult,
} from './worktree.types';

interface GitExecError extends Error {
  code?: string | number | null;
  stdout?: string;
  stderr?: string;
}

const GIT_TIMEOUT_MS = 30000;
const MERGE_TIMEOUT_MS = 60000;
const MAX_GIT_OUTPUT_BYTES = 16 * 1024 * 1024;

function safeDirName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, '_') || 'default';
}

function safeBranchPart(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

function describeGitError(error: unknown): string {
  if (error && typeof error === 'object') {
    const execError = error as GitExecError;
    const stderr = (execError.stderr ?? '').trim();
    const stdout = (execError.stdout ?? '').trim();
    if (stderr || stdout) return [stderr, stdout].filter(Boolean).join('\n');
    if (execError.message) return execError.message.replace(/^Command failed: git\s*/, '');
  }
  return 'Не удалось выполнить команду git';
}

function execGit(args: string[], cwd: string, timeoutMs = GIT_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd,
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
        },
        maxBuffer: MAX_GIT_OUTPUT_BYTES,
        timeout: timeoutMs,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          const execError = error as GitExecError;
          execError.stdout = String(stdout ?? '');
          execError.stderr = String(stderr ?? '');
          reject(execError);
          return;
        }
        resolve(String(stdout ?? ''));
      },
    );
  });
}

function normalizePrefix(output: string): string {
  const prefix = output.trim().replace(/\\/g, '/');
  if (!prefix) return '';
  return prefix.endsWith('/') ? prefix : `${prefix}/`;
}

/**
 * Создание и вмерживание сессионных git-worktree.
 *
 * Worktree живёт вне основного проекта — в `<DATA_DIR>/worktrees/<projectId>/<sessionId>`,
 * чтобы harness и файловые индексы проекта не видели его как обычную подпапку.
 */
@Injectable()
export class WorktreesService {
  constructor(private readonly harnessPresets: HarnessPresetsService) {}

  private worktreeRoot(projectId: string, sessionId: string): string {
    return path.join(
      this.harnessPresets.getDataDir(),
      'worktrees',
      safeDirName(projectId),
      safeDirName(sessionId),
    );
  }

  /** Создаёт отдельную ветку и worktree для сессии от текущей ветки проекта. */
  async createForSession(input: WorktreeCreateInput): Promise<SessionWorktree> {
    const projectPath = path.resolve(input.projectPath);
    try {
      const stat = await fs.stat(projectPath);
      if (!stat.isDirectory()) throw new Error('not a directory');
    } catch {
      throw new BadRequestException('Директория проекта недоступна для создания worktree');
    }

    try {
      const inside = (await execGit(['rev-parse', '--is-inside-work-tree'], projectPath)).trim();
      if (inside !== 'true') throw new Error('not a work tree');
    } catch {
      throw new BadRequestException(
        'Нельзя создать отдельную ветку: проект не является Git-репозиторием',
      );
    }

    let repoRoot = '';
    let prefix = '';
    let baseBranch = '';
    try {
      repoRoot = (await execGit(['rev-parse', '--show-toplevel'], projectPath)).trim();
      prefix = normalizePrefix(await execGit(['rev-parse', '--show-prefix'], projectPath));
      baseBranch = (await execGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], projectPath)).trim();
    } catch {
      throw new BadRequestException(
        'Нельзя создать отдельную ветку: проект находится в detached HEAD или репозиторий не инициализирован',
      );
    }
    if (!baseBranch) {
      throw new BadRequestException(
        'Нельзя создать отдельную ветку: текущая ветка репозитория не определена',
      );
    }
    try {
      await execGit(['rev-parse', '--verify', '--quiet', 'HEAD'], projectPath);
    } catch {
      throw new BadRequestException(
        'Нельзя создать отдельную ветку: в репозитории ещё нет ни одного коммита',
      );
    }

    const taskPart = input.taskId ? safeBranchPart(input.taskId) : 'session';
    const sessionPart = safeBranchPart(input.sessionId.slice(0, 8));
    const baseName = `dev-brain/${taskPart}-${sessionPart}`;
    let branch = baseName;
    for (let suffix = 2; suffix < 1000; suffix += 1) {
      const exists = await execGit(
        ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`],
        projectPath,
      )
        .then(() => true)
        .catch(() => false);
      if (!exists) break;
      branch = `${baseName}-${suffix}`;
    }

    const worktreeRoot = this.worktreeRoot(input.projectId, input.sessionId);
    await fs.rm(worktreeRoot, { recursive: true, force: true }).catch(() => undefined);
    await fs.mkdir(path.dirname(worktreeRoot), { recursive: true });

    try {
      await execGit(
        ['worktree', 'add', '-b', branch, worktreeRoot, baseBranch],
        repoRoot,
        MERGE_TIMEOUT_MS,
      );
    } catch (error) {
      await fs.rm(worktreeRoot, { recursive: true, force: true }).catch(() => undefined);
      throw new BadRequestException(
        `Не удалось создать worktree: ${describeGitError(error)}`,
      );
    }

    const workPath = prefix
      ? path.join(worktreeRoot, ...prefix.replace(/\/$/, '').split('/'))
      : worktreeRoot;
    return {
      branch,
      path: workPath,
      baseBranch,
      taskId: input.taskId,
      createdAt: new Date().toISOString(),
      mergedAt: null,
    };
  }

  /**
   * Коммитит незакоммиченные изменения worktree (если есть), мержит ветку в
   * текущую основную ветку проекта и убирает worktree/ветку. При конфликте
   * merge откатывается (`merge --abort`), worktree и ветка сохраняются.
   */
  async merge(input: WorktreeMergeInput): Promise<WorktreeMergeResult> {
    const worktree = input.worktree;
    const projectPath = path.resolve(input.projectPath);
    const branch = worktree.branch;

    const branchExists = await execGit(
      ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`],
      projectPath,
    )
      .then(() => true)
      .catch(() => false);
    if (!branchExists) {
      throw new BadRequestException(`Ветка worktree не найдена: ${branch}`);
    }

    let currentBranch: string;
    try {
      currentBranch = (
        await execGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], projectPath)
      ).trim();
    } catch {
      throw new BadRequestException(
        'Основной проект находится в detached HEAD — переключитесь на основную ветку',
      );
    }
    if (worktree.baseBranch && currentBranch !== worktree.baseBranch) {
      throw new BadRequestException(
        `В основной папке открыта ветка «${currentBranch}», а worktree создан от «${worktree.baseBranch}». Переключитесь на «${worktree.baseBranch}» и повторите вмерживание`,
      );
    }

    let worktreeRoot: string | null = null;
    if (worktree.path) {
      try {
        worktreeRoot = (
          await execGit(['rev-parse', '--show-toplevel'], worktree.path)
        ).trim();
      } catch {
        worktreeRoot = null;
      }
    }

    let committedChanges = false;
    if (worktreeRoot) {
      const statusOutput = await execGit(['status', '--porcelain'], worktreeRoot);
      if (statusOutput.trim()) {
        try {
          await execGit(['add', '-A'], worktreeRoot);
          await execGit(['commit', '-m', input.commitMessage], worktreeRoot, MERGE_TIMEOUT_MS);
          committedChanges = true;
        } catch (error) {
          throw new BadRequestException(
            `Не удалось закоммитить изменения worktree: ${describeGitError(error)}`,
          );
        }
      }
    }

    const hasNewCommits = await execGit(['rev-list', '--count', `${branch} ^HEAD`], projectPath)
      .then((output) => Number(output.trim()) > 0)
      .catch(() => true);

    let commitHash: string | null = null;
    if (hasNewCommits) {
      try {
        commitHash =
          (await execGit(['rev-parse', branch], projectPath)).trim() || null;
        await execGit(
          ['-c', 'core.editor=true', 'merge', '--no-edit', branch],
          projectPath,
          MERGE_TIMEOUT_MS,
        );
        commitHash = (await execGit(['rev-parse', 'HEAD'], projectPath)).trim() || commitHash;
      } catch (error) {
        await execGit(['merge', '--abort'], projectPath).catch(() => undefined);
        throw new BadRequestException(
          `Не удалось вмержить ветку ${branch}: ${describeGitError(error)}`,
        );
      }
    }

    // Очистка: удаляем worktree и слитую ветку. Ошибки очистки не отменяют merge.
    if (worktreeRoot) {
      const removed = await execGit(
        ['worktree', 'remove', '--force', worktreeRoot],
        projectPath,
      )
        .then(() => true)
        .catch(() => false);
      if (!removed) {
        await fs.rm(worktreeRoot, { recursive: true, force: true }).catch(() => undefined);
        await execGit(['worktree', 'prune'], projectPath).catch(() => undefined);
      }
    } else {
      await execGit(['worktree', 'prune'], projectPath).catch(() => undefined);
    }
    await execGit(['branch', '-D', branch], projectPath).catch(() => undefined);

    return { merged: true, branch, commitHash, committedChanges };
  }
}
