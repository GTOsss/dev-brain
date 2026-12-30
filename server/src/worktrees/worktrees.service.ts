import { BadRequestException, Injectable } from '@nestjs/common';
import { execFile } from 'child_process';
import { existsSync, promises as fs } from 'fs';
import type { Dirent } from 'fs';
import * as path from 'path';
import { HarnessPresetsService } from '../harness/harness-presets.service';
import { cleanSessionTitle, resolveManualWorktreeTaskTitle } from '../sessions/session-title';
import { normalizeTaskScope, normalizeTaskType } from '../tasks/task-frontmatter';
import { safeBranchPart, slugifyWorktreePart } from './worktree-names';
import type {
  SessionWorktree,
  WorktreeCreateInput,
  WorktreeInspection,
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
    // Worktree создан от baseBranch и не видит незакоммиченных правок
    // `.task-manager` в основной папке — синхронизируем файлы задач, чтобы
    // агент в worktree работал с актуальным (причёсанным) описанием.
    await this.syncTaskFiles(projectPath, workPath).catch(() => undefined);
    return {
      branch,
      path: workPath,
      baseBranch,
      baseCommit,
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

  /** Зеркалирует `.task-manager/{todo,done}/*.md` основной папки в worktree. */
  private async syncTaskFiles(sourceProjectPath: string, targetWorkPath: string): Promise<void> {
    const sourceTaskRoot = path.join(sourceProjectPath, '.task-manager');
    const targetTaskRoot = path.join(targetWorkPath, '.task-manager');
    for (const status of ['todo', 'done']) {
      const sourceDir = path.join(sourceTaskRoot, status);
      const targetDir = path.join(targetTaskRoot, status);
      let sourceEntries: Dirent[] = [];
      try {
        sourceEntries = await fs.readdir(sourceDir, { withFileTypes: true });
      } catch {
        continue;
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
      if (sourceFiles.size === 0) continue;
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
        if (branchCommit && baseCommit && branchCommit !== baseCommit) {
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
    const projectPath = path.resolve(input.projectPath);
    const branch = worktree.branch;
    const branchRef = `refs/heads/${branch}`;

    if (!(await this.refExists(branchRef, projectPath))) {
      throw new BadRequestException(`Ветка worktree не найдена: ${branch}`);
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

    let compareRef = 'HEAD';
    if (worktree.baseBranch) {
      compareRef = `refs/heads/${worktree.baseBranch}`;
      if (!(await this.refExists(compareRef, projectPath))) {
        throw new BadRequestException(
          `Основная ветка «${worktree.baseBranch}» не найдена в репозитории`,
        );
      }
    }

    const pending = await this.countCommitsNotIn(branchRef, compareRef, projectPath).catch(
      () => 1,
    );
    let commitHash: string | null = null;
    if (pending === 0) {
      commitHash = await this.revParse(compareRef, projectPath);
      return {
        merged: true,
        branch,
        commitHash,
        committedChanges,
        alreadyMerged: true,
      };
    }

    if (worktree.baseBranch) {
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
      if (currentBranch !== worktree.baseBranch) {
        throw new BadRequestException(
          `В основной папке открыта ветка «${currentBranch}», а worktree создан от «${worktree.baseBranch}». Переключитесь на «${worktree.baseBranch}» и повторите вмерживание`,
        );
      }
    }

    const repoRoot = await this.resolveRepoRoot(projectPath);
    let userPaths: string[] = [];
    try {
      userPaths = await this.listWorkingTreePaths(repoRoot);
    } catch (error) {
      throw new BadRequestException(
        `Не удалось проверить состояние основной папки: ${describeGitError(error)}`,
      );
    }

    let stash: UserStashInfo | null = null;
    if (userPaths.length > 0) {
      const branchPaths = await this.listBranchChangedPaths(repoRoot, branchRef);
      const overlapping = userPaths.filter((filePath) => branchPaths.has(filePath));
      if (overlapping.length > 0) {
        throw new BadRequestException(
          `Не удалось вмержить ветку ${branch}: незакоммиченные изменения в основной папке пересекаются с изменениями ветки (${formatPathList(overlapping)}). Закоммитьте, уберите или переименуйте эти изменения и повторите вмерживание`,
        );
      }
      stash = await this.stashUserChanges(repoRoot, branch);
    }

    const restoreStashAfterMerge = async (): Promise<void> => {
      const mergedStash = stash;
      if (!mergedStash) return;
      const restored = await this.popUserStash(repoRoot, mergedStash);
      if (!restored.ok) {
        throw new BadRequestException(
          `Ветка ${branch} вмержена${commitHash ? ` (коммит ${commitHash})` : ''}, но не удалось вернуть незакоммиченные изменения основной папки: ${restored.error}. Изменения сохранены в git stash (${mergedStash.message}) — разрешите конфликт и выполните git stash pop`,
        );
      }
    };

    try {
      commitHash = await this.revParse('HEAD', projectPath);
      await execGit(
        ['-c', 'core.editor=true', 'merge', '--squash', branch],
        projectPath,
        MERGE_TIMEOUT_MS,
      );
      const hasStagedChanges = await execGit(
        ['diff', '--cached', '--quiet'],
        projectPath,
      )
        .then(() => false)
        .catch(() => true);
      if (!hasStagedChanges) {
        await this.clearSquashMessage(projectPath);
        await restoreStashAfterMerge();
        return { merged: true, branch, commitHash, committedChanges, alreadyMerged: true };
      }
      await execGit(['commit', '-m', input.commitMessage], projectPath, MERGE_TIMEOUT_MS);
      await this.clearSquashMessage(projectPath);
      commitHash = (await this.revParse('HEAD', projectPath)) ?? commitHash;
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      // Правки пользователя (если были) убраны в stash, поэтому безопасно
      // вернуть основную папку к HEAD и убрать следы незавершённого squash.
      await execGit(['reset', '--hard', 'HEAD'], repoRoot).catch(() => undefined);
      await this.clearSquashMessage(projectPath);
      let restoreNote = '';
      const failedStash = stash;
      if (failedStash) {
        const restored = await this.popUserStash(repoRoot, failedStash);
        restoreNote = restored.ok
          ? ''
          : `. Не удалось вернуть незакоммиченные изменения основной папки (${restored.error}); они сохранены в git stash (${failedStash.message}) — выполните git stash pop вручную`;
      }
      throw new BadRequestException(
        `Не удалось вмержить ветку ${branch}: ${describeGitError(error)}${restoreNote}`,
      );
    }

    await restoreStashAfterMerge();

    return { merged: true, branch, commitHash, committedChanges, alreadyMerged: false };
  }

  /**
   * Удаляет worktree и ветку после успешного мержа. Best-effort: ошибки
   * очистки не отменяют уже зафиксированный результат.
   */
  async cleanup(projectPath: string, worktree: SessionWorktree): Promise<void> {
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

    if (worktreeRoot) {
      const removed = await execGit(
        ['worktree', 'remove', '--force', worktreeRoot],
        root,
      )
        .then(() => true)
        .catch(() => false);
      if (!removed) {
        await fs.rm(worktreeRoot, { recursive: true, force: true }).catch(() => undefined);
        await execGit(['worktree', 'prune'], root).catch(() => undefined);
      }
    } else {
      await execGit(['worktree', 'prune'], root).catch(() => undefined);
    }
    if (!worktree.baseBranch || worktree.branch !== worktree.baseBranch) {
      await execGit(['branch', '-D', worktree.branch], root).catch(() => undefined);
    }
  }
}
