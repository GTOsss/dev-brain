import { BadRequestException, Injectable } from '@nestjs/common';
import { execFile } from 'child_process';
import { existsSync, promises as fs } from 'fs';
import type { Dirent } from 'fs';
import * as path from 'path';
import { HarnessPresetsService } from '../harness/harness-presets.service';
import { cleanSessionTitle, resolveManualWorktreeTaskTitle } from '../sessions/session-title';
import { normalizeTaskScope, normalizeTaskType } from '../tasks/task-frontmatter';
import { safeBranchPart, slugifyWorktreePart } from './worktree-names';
import { appendWorktreeMergeLog, executeMergeJob } from './worktree-merge.engine';
import {
  createWorkingTreeSnapshot,
  describeSnapshotGitError,
  hasWorkingTreeChanges,
  removeSnapshotRef,
  snapshotRefName,
} from './worktree-snapshot';
import { WorktreeMergeException } from './worktree-merge.exception';
import type {
  SessionWorktree,
  WorktreeCreateInput,
  WorktreeInspection,
  WorktreeMergeInput,
  WorktreeMergeJob,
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

interface UserStashInfo {
  ref: string;
  message: string;
}

function parseNullSeparated(output: string): string[] {
  return output.split('\0').filter((entry) => entry.length > 0);
}

/** Пути из `git status --porcelain=v1 -z --no-renames` (отслеживаемые и неотслеживаемые). */
function parseStatusPaths(output: string): string[] {
  const paths: string[] = [];
  for (const entry of output.split('\0')) {
    if (entry.length < 4) continue;
    const filePath = entry.slice(3);
    if (filePath) paths.push(filePath);
  }
  return paths;
}

function formatPathList(paths: string[], max = 5): string {
  const shown = paths.slice(0, max).join(', ');
  return paths.length > max ? `${shown} и ещё ${paths.length - max}` : shown;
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
    let baseCommit: string | null = null;
    try {
      baseCommit =
        (await execGit(['rev-parse', '--verify', '--quiet', 'HEAD'], projectPath)).trim() ||
        null;
    } catch {
      throw new BadRequestException(
        'Нельзя создать отдельную ветку: в репозитории ещё нет ни одного коммита',
      );
    }

    // Если в основной папке есть незакоммиченные/неотслеживаемые правки —
    // фиксируем снимок рабочей копии служебным коммитом (без изменения
    // основной ветки/индекса/рабочей копии) и стартуем ветку от него.
    let baseSnapshot: string | null = null;
    try {
      if (await hasWorkingTreeChanges(repoRoot)) {
        const snapshot = await createWorkingTreeSnapshot(repoRoot, {
          parent: baseCommit as string,
          commit: true,
          message: `dev-brain: снимок рабочей копии перед стартом сессии ${input.sessionId}`,
        });
        if (snapshot.commit) {
          baseSnapshot = snapshot.commit;
          await execGit(
            ['update-ref', snapshotRefName(input.sessionId), baseSnapshot],
            repoRoot,
          );
        }
      }
    } catch (error) {
      await removeSnapshotRef(repoRoot, input.sessionId).catch(() => undefined);
      throw new BadRequestException(
        `Не удалось создать снимок рабочей копии: ${describeSnapshotGitError(error)}`,
      );
    }

    const isTaskWorktree = Boolean(input.taskId);
    const sessionTitle = cleanSessionTitle(input.sessionTitle ?? '');
    const taskTitle = isTaskWorktree
      ? input.taskTitle?.trim() || (input.taskId as string)
      : resolveManualWorktreeTaskTitle({
          title: input.sessionTitle ?? '',
          originText: input.originText ?? '',
        });
    const taskType = isTaskWorktree ? normalizeTaskType(input.taskType) : 'chore';
    const taskScope = isTaskWorktree
      ? normalizeTaskScope(input.taskScope)
      : normalizeTaskScope(slugifyWorktreePart(input.projectName ?? '', 30));

    const titleSlug =
      slugifyWorktreePart(taskTitle, 40) || (isTaskWorktree ? 'task' : 'session');
    const idPart = safeBranchPart(input.taskId ?? input.sessionId.slice(0, 8)) || 'session';
    const baseName = `dev-brain/${titleSlug}-${idPart}`;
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
        ['worktree', 'add', '-b', branch, worktreeRoot, baseSnapshot ?? baseBranch],
        repoRoot,
        MERGE_TIMEOUT_MS,
      );
    } catch (error) {
      await fs.rm(worktreeRoot, { recursive: true, force: true }).catch(() => undefined);
      await removeSnapshotRef(repoRoot, input.sessionId).catch(() => undefined);
      throw new BadRequestException(
        `Не удалось создать worktree: ${describeGitError(error)}`,
      );
    }

    const workPath = prefix
      ? path.join(worktreeRoot, ...prefix.replace(/\/$/, '').split('/'))
      : worktreeRoot;
    // Для новых записей со снимком все незакоммиченные файлы (включая
    // `.task-manager`) уже в ветке. Зеркалирование нужно только для старых
    // записей без снимка (worktree создан от последнего коммита baseBranch).
    if (!baseSnapshot) {
      await this.syncTaskFiles(projectPath, workPath).catch(() => undefined);
    }
    return {
      branch,
      path: workPath,
      baseBranch,
      baseCommit,
      baseSnapshot,
      mergedCommit: null,
      taskId: input.taskId,
      taskTitle,
      taskType,
      taskScope,
      sessionTitle: sessionTitle || null,
      createdAt: new Date().toISOString(),
      mergedAt: null,
      missingAt: null,
    };
  }

  /**
   * Перед первым запуском в уже пред-созданном worktree досинхронизирует
   * `.task-manager/*.md` из основной папки (файл задачи могли поправить после
   * создания ветки, до отправки сообщения). Best-effort.
   */
  async syncTaskFilesIntoWorktree(sourceProjectPath: string, worktreePath: string): Promise<void> {
    await this.syncTaskFiles(sourceProjectPath, worktreePath).catch(() => undefined);
  }

  /** Зеркалирует `.task-manager/*.md` основной папки в worktree. */
  private async syncTaskFiles(sourceProjectPath: string, targetWorkPath: string): Promise<void> {
    const sourceDir = path.join(sourceProjectPath, '.task-manager');
    const targetDir = path.join(targetWorkPath, '.task-manager');
    let sourceEntries: Dirent[] = [];
    try {
      sourceEntries = await fs.readdir(sourceDir, { withFileTypes: true });
    } catch {
      return;
    }
    const sourceFiles = new Set(
      sourceEntries
        .filter(
          (entry) =>
            entry.isFile() &&
            !entry.isSymbolicLink() &&
            entry.name.toLowerCase().endsWith('.md'),
        )
        .map((entry) => entry.name),
    );
    let targetEntries: Dirent[] = [];
    try {
      targetEntries = await fs.readdir(targetDir, { withFileTypes: true });
    } catch {
      targetEntries = [];
    }
    for (const entry of targetEntries) {
      if (
        entry.isFile() &&
        !entry.isSymbolicLink() &&
        entry.name.toLowerCase().endsWith('.md') &&
        !sourceFiles.has(entry.name)
      ) {
        await fs.rm(path.join(targetDir, entry.name), { force: true }).catch(() => undefined);
      }
    }
    if (sourceFiles.size === 0) return;
    await fs.mkdir(targetDir, { recursive: true });
    for (const name of sourceFiles) {
      const sourceFile = path.join(sourceDir, name);
      const targetFile = path.join(targetDir, name);
      const [sourceContent, targetContent] = await Promise.all([
        fs.readFile(sourceFile, 'utf8').catch(() => null),
        fs.readFile(targetFile, 'utf8').catch(() => null),
      ]);
      if (sourceContent === null) continue;
      if (sourceContent !== targetContent) {
        await fs.writeFile(targetFile, sourceContent, 'utf8');
      }
    }
  }

  private async refExists(ref: string, cwd: string): Promise<boolean> {
    return execGit(['rev-parse', '--verify', '--quiet', ref], cwd)
      .then(() => true)
      .catch(() => false);
  }

  private async revParse(ref: string, cwd: string): Promise<string | null> {
    try {
      return (await execGit(['rev-parse', ref], cwd)).trim() || null;
    } catch {
      return null;
    }
  }

  private async countCommitsNotIn(ref: string, baseRef: string, cwd: string): Promise<number> {
    const output = await execGit(['rev-list', '--count', ref, `^${baseRef}`], cwd);
    return Number(output.trim());
  }

  /**
   * Сверяет запись о worktree с реальным состоянием git: существует ли ветка,
   * есть ли каталог worktree и не влиты ли коммиты ветки в основную ветку.
   * Только что созданный worktree без коммитов вмержённым не считается — для
   * этого сравниваем HEAD ветки с сохранённым `baseCommit`.
   */
  async inspect(worktree: SessionWorktree, projectPath: string): Promise<WorktreeInspection> {
    const root = path.resolve(projectPath);
    const branchRef = `refs/heads/${worktree.branch}`;
    const branchExists = await this.refExists(branchRef, root);
    const worktreeExists = worktree.path ? existsSync(worktree.path) : false;
    let mergedIntoBase = false;

    if (branchExists) {
      const baseRef = worktree.baseBranch ? `refs/heads/${worktree.baseBranch}` : 'HEAD';
      const baseExists = worktree.baseBranch
        ? await this.refExists(baseRef, root)
        : true;
      if (baseExists) {
        const branchCommit = await this.revParse(branchRef, root);
        const baseCommit = await this.revParse(baseRef, root);
        if (worktree.baseSnapshot) {
          // Ветка стартует от снимка S: без коммитов агента (tip === S) это
          // «нет работы», а не «вмержено». Вмержённой считаем, когда коммиты
          // ветки уже содержатся в основной ветке.
          const snapshotCommit = await this.revParse(worktree.baseSnapshot, root);
          if (branchCommit && snapshotCommit && branchCommit !== snapshotCommit) {
            try {
              const pending = await this.countCommitsNotIn(branchRef, baseRef, root);
              mergedIntoBase = pending === 0;
            } catch {
              mergedIntoBase = false;
            }
          }
        } else if (branchCommit && baseCommit && branchCommit !== baseCommit) {
          try {
            const pending = await this.countCommitsNotIn(branchRef, baseRef, root);
            if (pending === 0) {
              if (worktree.baseCommit) {
                mergedIntoBase = branchCommit !== worktree.baseCommit;
              } else {
                // Старые записи без baseCommit: если ветка уже стала предком
                // основной — считаем вмержённой (свежий worktree без коммитов
                // обычно совпадает с baseBranch и отсекается проверкой выше).
                mergedIntoBase = true;
              }
            }
          } catch {
            mergedIntoBase = false;
          }
        }
      }
    }

    return { branchExists, worktreeExists, mergedIntoBase };
  }

  private async clearSquashMessage(projectPath: string): Promise<void> {
    try {
      const gitPath = await execGit(['rev-parse', '--git-path', 'SQUASH_MSG'], projectPath);
      const target = path.resolve(projectPath, gitPath.trim());
      await fs.rm(target, { force: true }).catch(() => undefined);
    } catch {
      // ignore
    }
  }

  private async resolveRepoRoot(projectPath: string): Promise<string> {
    try {
      return (await execGit(['rev-parse', '--show-toplevel'], projectPath)).trim() || projectPath;
    } catch {
      return projectPath;
    }
  }

  /** Все изменённые в основной папке пути: staged, unstaged и неотслеживаемые (не ignored). */
  private async listWorkingTreePaths(repoRoot: string): Promise<string[]> {
    const output = await execGit(
      ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'],
      repoRoot,
    );
    return [...new Set(parseStatusPaths(output))].sort();
  }

  /** Пути, которые меняет ветка относительно merge-base с текущим HEAD. */
  private async listBranchChangedPaths(
    repoRoot: string,
    branchRef: string,
  ): Promise<Set<string>> {
    let base = '';
    try {
      base = (await execGit(['merge-base', 'HEAD', branchRef], repoRoot)).trim();
    } catch {
      base = '';
    }
    const range = base ? [base, branchRef] : ['HEAD', branchRef];
    try {
      const output = await execGit(
        ['diff', '--name-only', '-z', '--no-renames', ...range],
        repoRoot,
      );
      return new Set(parseNullSeparated(output));
    } catch {
      return new Set();
    }
  }

  private async stashUserChanges(repoRoot: string, branch: string): Promise<UserStashInfo> {
    const message = `dev-brain: правки основной папки перед squash-мержем ${branch}`;
    try {
      await execGit(
        ['stash', 'push', '--include-untracked', '--message', message],
        repoRoot,
        MERGE_TIMEOUT_MS,
      );
      const ref = (
        await execGit(['rev-parse', '--verify', '--quiet', 'refs/stash'], repoRoot)
      ).trim();
      if (!ref) throw new Error('stash не создан');
      return { ref, message };
    } catch (error) {
      throw new BadRequestException(
        `Не удалось сохранить незакоммиченные изменения основной папки: ${describeGitError(error)}`,
      );
    }
  }

  /**
   * Возвращает правки пользователя поверх текущего HEAD (staged/unstaged/untracked).
   * При конфликте stash не удаляется и остаётся доступным для ручного разбора.
   */
  private async popUserStash(
    repoRoot: string,
    stash: UserStashInfo,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    try {
      const top = (
        await execGit(['rev-parse', '--verify', '--quiet', 'stash@{0}'], repoRoot).catch(() => '')
      ).trim();
      const selector = top === stash.ref ? 'stash@{0}' : stash.ref;
      await execGit(['stash', 'pop', '--index', selector], repoRoot, MERGE_TIMEOUT_MS);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: describeGitError(error) };
    }
  }

  /**
   * Коммитит незакоммиченные изменения worktree (если есть) и вливает ветку в
   * основную ветку одним squash-коммитом (плоская история, один коммит на
   * сессию). Сам по себе не удаляет worktree/ветку — очистка вынесена в
   * `cleanup`, чтобы вызывающий сервис успел зафиксировать факт мержа в БД до
   * разрушительных операций. Идемпотентен: если ветка уже содержится в
   * основной, возвращает `alreadyMerged: true`.
   *
   * Незакоммиченные правки пользователя в основной папке (staged/unstaged/
   * неотслеживаемые) сохраняются через `git stash push --include-untracked` и
   * возвращаются поверх нового squash-коммита (`git stash pop --index`). Если
   * правки пересекаются с путями, которые меняет ветка, мерж отклоняется до
   * каких-либо изменений в основной папке. При ошибке/конфликте squash
   * основная папка возвращается к HEAD, правки пользователя возвращаются из
   * stash, worktree и ветка сохраняются.
   */
  async merge(input: WorktreeMergeInput): Promise<WorktreeMergeResult> {
    const worktree = input.worktree;
    const now = new Date().toISOString();
    const job: WorktreeMergeJob = {
      jobId: `direct-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      sessionId: '',
      projectPath: path.resolve(input.projectPath),
      branch: worktree.branch,
      baseBranch: worktree.baseBranch ?? null,
      commitMessage: input.commitMessage,
      worktreePath: worktree.path ?? null,
      expectedHead: null,
      newCommit: null,
      stashRef: null,
      stashMessage: null,
      committedChanges: false,
      fallback: null,
      baseSnapshot: worktree.baseSnapshot ?? null,
      stage: 'prepared',
      createdAt: now,
      updatedAt: now,
      workerPid: null,
      steps: [],
      result: null,
      error: null,
    };
    const state = await executeMergeJob(job, async () => undefined, {
      log: false,
      dataDir: this.harnessPresets.getDataDir(),
    });
    if (state.error) {
      throw new WorktreeMergeException(state.error);
    }
    if (!state.result) {
      throw new WorktreeMergeException({
        code: 'GIT_ERROR',
        message: `Не удалось вмержить ветку ${worktree.branch}: операция не завершена`,
        stage: state.stage,
        recoverable: true,
        jobId: state.jobId,
      });
    }
    return state.result;
  }

  /**
   * Удаляет worktree и ветку после успешного мержа. Best-effort: ошибки
   * очистки не отменяют уже зафиксированный результат.
   */
  async cleanup(
    projectPath: string,
    worktree: SessionWorktree,
    sessionId?: string | null,
  ): Promise<void> {
    const root = path.resolve(projectPath);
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

    const errors: string[] = [];
    if (worktreeRoot) {
      const removed = await execGit(
        ['worktree', 'remove', '--force', worktreeRoot],
        root,
      )
        .then(() => true)
        .catch((error) => {
          errors.push(`worktree remove: ${describeGitError(error)}`);
          return false;
        });
      if (!removed) {
        await fs.rm(worktreeRoot, { recursive: true, force: true }).catch((error) => {
          errors.push(`fs.rm: ${error instanceof Error ? error.message : String(error)}`);
        });
        await execGit(['worktree', 'prune'], root).catch((error) => {
          errors.push(`worktree prune: ${describeGitError(error)}`);
        });
      }
    } else {
      await execGit(['worktree', 'prune'], root).catch((error) => {
        errors.push(`worktree prune: ${describeGitError(error)}`);
      });
    }
    if (!worktree.baseBranch || worktree.branch !== worktree.baseBranch) {
      await execGit(['branch', '-D', worktree.branch], root).catch((error) => {
        errors.push(`branch -D: ${describeGitError(error)}`);
      });
    }
    if (sessionId) {
      await removeSnapshotRef(root, sessionId).catch(() => undefined);
    }
    if (errors.length > 0) {
      await appendWorktreeMergeLog(root, {
        time: new Date().toISOString(),
        event: 'cleanup_error',
        branch: worktree.branch,
        errors,
      });
    }
  }
}
