import type { SessionOrigin } from '../sessions/session-origin';
import {
  cleanSessionTitle,
  isPlaceholderSessionTitle,
  MANUAL_WORKTREE_TITLE_FALLBACK,
  resolveManualWorktreeTaskTitle,
} from '../sessions/session-title';
import { normalizeTaskScope, normalizeTaskType } from '../tasks/task-frontmatter';
import type { SessionWorktree } from './worktree.types';
import { slugifyWorktreePart } from './worktree-names';

/** Дефолтный шаблон сообщения squash-коммита мержа worktree (русский Conventional Commits). */
export const WORKTREE_COMMIT_MESSAGE_TEMPLATE =
  '{{type}}({{scope}}): {{taskTitle}} ({{taskId}})';

export const WORKTREE_COMMIT_PLACEHOLDERS = [
  'type',
  'scope',
  'taskTitle',
  'taskId',
  'sessionTitle',
  'branch',
] as const;

export interface WorktreeCommitMessageVars {
  type: string;
  scope: string;
  taskTitle: string;
  taskId: string;
  sessionTitle: string;
  branch: string;
}

function sanitizeInline(value: string | null | undefined, fallback = ''): string {
  const cleaned = (value ?? '').replace(/\s+/g, ' ').trim();
  return cleaned || fallback;
}

/** Подставляет `{{...}}` в шаблон сообщения коммита; пустой scope убирает пустые скобки. */
export function renderWorktreeCommitMessage(
  template: string | null | undefined,
  vars: WorktreeCommitMessageVars,
): string {
  const replacements: Record<string, string> = {
    type: vars.type,
    scope: vars.scope,
    taskTitle: vars.taskTitle,
    taskId: vars.taskId,
    sessionTitle: vars.sessionTitle,
    branch: vars.branch,
  };
  const apply = (source: string): string => {
    let result = source.replace(
      /\{\{\s*(type|scope|taskTitle|taskId|sessionTitle|branch)\s*\}\}/g,
      (_match, key: string) => replacements[key] ?? '',
    );
    if (!vars.scope) result = result.replace(/\(\s*\)/g, '');
    return result
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .trim();
  };
  const source = template && template.trim() ? template : WORKTREE_COMMIT_MESSAGE_TEMPLATE;
  const rendered = apply(source);
  if (rendered) return rendered;
  return apply(WORKTREE_COMMIT_MESSAGE_TEMPLATE) || 'chore: изменения сессии';
}

/** Переменные шаблона из снимка метаданных worktree и сессии. */
export function buildWorktreeCommitMessageVars(
  worktree: SessionWorktree,
  session: { id: string; title: string; origin?: SessionOrigin | null },
  projectName: string,
): WorktreeCommitMessageVars {
  const manual = !worktree.taskId;
  const storedScope = normalizeTaskScope(worktree.taskScope);
  const fallbackScope = manual
    ? normalizeTaskScope(slugifyWorktreePart(projectName, 30))
    : null;
  const scope = storedScope ?? fallbackScope ?? '';
  const taskId = sanitizeInline(worktree.taskId ?? session.id.slice(0, 8));
  const storedTaskTitle = sanitizeInline(worktree.taskTitle);
  const resolvedManualTaskTitle = () =>
    sanitizeInline(
      resolveManualWorktreeTaskTitle({
        title: session.title,
        originText: session.origin?.text ?? '',
      }),
    );
  const taskTitle =
    manual && (!storedTaskTitle || storedTaskTitle === MANUAL_WORKTREE_TITLE_FALLBACK)
      ? sanitizeInline(resolvedManualTaskTitle(), storedTaskTitle || MANUAL_WORKTREE_TITLE_FALLBACK)
      : sanitizeInline(
          storedTaskTitle,
          manual ? resolvedManualTaskTitle() : taskId,
        );
  const storedSessionTitle = cleanSessionTitle(
    worktree.sessionTitle !== undefined && worktree.sessionTitle !== null
      ? worktree.sessionTitle
      : '',
  );
  const sessionTitle = sanitizeInline(
    storedSessionTitle &&
      !(manual && isPlaceholderSessionTitle(storedSessionTitle))
      ? storedSessionTitle
      : cleanSessionTitle(session.title),
  );
  return {
    type: normalizeTaskType(worktree.taskType ?? 'chore'),
    scope,
    taskTitle,
    taskId,
    sessionTitle,
    branch: sanitizeInline(worktree.branch),
  };
}
