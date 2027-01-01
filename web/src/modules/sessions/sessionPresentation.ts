import { splitSpecSegments, toSpecPathChip, type SpecPathChip } from '@/shared/specPaths';
import type { Session, SessionWorktree } from '@/shared/types';

export type SessionDotKind =
  | 'text'
  | 'task'
  | 'spec'
  | 'safe'
  | 'worktree'
  | 'preparation';

/** Кто включил режим отдельной ветки: задача с флагом `worktree` или пользователь вручную. */
export type SessionWorktreeOrigin = 'task' | 'manual';

export function getSessionWorktreeOrigin(
  worktree: SessionWorktree | null | undefined,
): SessionWorktreeOrigin | null {
  if (!worktree) return null;
  return worktree.taskId ? 'task' : 'manual';
}

export interface SessionDot {
  kind: SessionDotKind;
  /** Класс цвета точки (Tailwind). */
  colorClass: string;
  /** Подпись для доступности и легенды. */
  label: string;
}

export interface SessionPresentation {
  /** Видимый заголовок строки ('' — если вместо названия сразу показываются чипы). */
  title: string;
  /** Чистый текст первого запроса без токенов путей. */
  plainText: string;
  taskChips: SpecPathChip[];
  specChips: SpecPathChip[];
  /** Все чипы сессии: сначала задачи, затем спека. */
  chips: SpecPathChip[];
  /** Цветные точки-классификаторы сессии. */
  dots: SessionDot[];
  /** Есть ли в первом запросе обычный текст (не только ссылки). */
  hasText: boolean;
  /** Сессионный worktree (отдельная ветка), если сессия была запущена по задаче с флагом. */
  worktree: SessionWorktree | null;
  /** Источник режима worktree: задача с флагом `worktree` или ручное включение. */
  worktreeOrigin: SessionWorktreeOrigin | null;
  /** Работает в отдельной ветке и ещё не вмержена — требует внимания пользователя. */
  worktreeActive: boolean;
  /** Отдельная ветка уже вмержена обратно в основную. */
  worktreeMerged: boolean;
  /** Ветка/worktree пропали без признака мержа (сверка с git). */
  worktreeMissing: boolean;
  /** Сессия помечена как подготовка к работе (черновик задачи). */
  preparation: boolean;
  /** Новый/пустой чат без первого сообщения (показывается обзорщик спецификации). */
  emptyChat: boolean;
  /** Есть непрочитанный ответ harness. */
  unread: boolean;
}

const DOT_TEXT: SessionDot = {
  kind: 'text',
  colorClass: 'bg-slate-400',
  label: 'Текстовый запрос',
};
const DOT_TASK: SessionDot = {
  kind: 'task',
  colorClass: 'bg-amber-400',
  label: 'Задача',
};
const DOT_SPEC: SessionDot = {
  kind: 'spec',
  colorClass: 'bg-blue-400',
  label: 'Спецификация',
};
const DOT_SAFE: SessionDot = {
  kind: 'safe',
  colorClass: 'bg-emerald-400',
  label: 'Безопасный режим',
};
const DOT_WORKTREE: SessionDot = {
  kind: 'worktree',
  colorClass: 'bg-violet-400',
  label: 'Отдельная ветка (не вмержена)',
};
const DOT_WORKTREE_MISSING: SessionDot = {
  kind: 'worktree',
  colorClass: 'bg-rose-400',
  label: 'Отдельная ветка (ветка потеряна)',
};
const DOT_PREPARATION: SessionDot = {
  kind: 'preparation',
  colorClass: 'bg-teal-400',
  label: 'Подготовка к работе (подготовительная сессия по задаче)',
};

function uniqueChips(chips: SpecPathChip[]): SpecPathChip[] {
  const seen = new Set<string>();
  const result: SpecPathChip[] = [];
  for (const chip of chips) {
    if (seen.has(chip.token)) continue;
    seen.add(chip.token);
    result.push(chip);
  }
  return result;
}

/** Разделяет произвольный текст на обычный текст и чипы путей `.spec/`/`.task-manager/`. */
function splitTextAndChips(value: string): {
  text: string;
  chips: SpecPathChip[];
} {
  const segments = splitSpecSegments(value);
  const textParts: string[] = [];
  const chips: SpecPathChip[] = [];
  for (const segment of segments) {
    if (segment.type === 'text') textParts.push(segment.text);
    else chips.push(segment.chip);
  }
  return {
    text: textParts.join(' ').replace(/\s+/g, ' ').trim(),
    chips: uniqueChips(chips),
  };
}

/**
 * Представление сессии для списка и preview-тултипа: заголовок, чипы задач/спеки,
 * чистый текст первого запроса и цветные точки-классификаторы.
 */
export function describeSession(session: Session): SessionPresentation {
  const origin = session.origin ?? null;
  let taskChips: SpecPathChip[];
  let specChips: SpecPathChip[];
  let plainText: string;
  let title: string;
  let hasText: boolean;

  if (origin) {
    taskChips = uniqueChips(origin.tasks.map((token) => toSpecPathChip(token)));
    specChips = uniqueChips(origin.specs.map((token) => toSpecPathChip(token)));
    // Чистый текст — первый запрос без токенов-ссылок.
    plainText = splitTextAndChips(origin.text).text;
    hasText = plainText.length > 0;
    const onlyRefs = !hasText && (taskChips.length > 0 || specChips.length > 0);
    // Если поручили только задачу/спеку без текста — вместо названия сразу чипы.
    title = onlyRefs ? '' : session.title;
  } else {
    // Старые сессии без origin: раскладываем заголовок на текст и чипы.
    const parsed = splitTextAndChips(session.title);
    taskChips = parsed.chips.filter((chip) => chip.kind === 'task');
    specChips = parsed.chips.filter((chip) => chip.kind === 'spec');
    plainText = parsed.text;
    hasText = plainText.length > 0 || parsed.chips.length === 0;
    title = plainText || (parsed.chips.length === 0 ? session.title : '');
  }

  const chips = [...taskChips, ...specChips];
  const hasTask = taskChips.length > 0;
  const hasSpec = specChips.length > 0;
  const worktree = session.worktree ?? null;
  const worktreeOrigin = getSessionWorktreeOrigin(worktree);
  const worktreeMerged = Boolean(worktree?.mergedAt);
  const worktreeMissing = Boolean(worktree && !worktreeMerged && worktree.missingAt);
  const worktreeActive = Boolean(worktree && !worktreeMerged && !worktreeMissing);
  const preparation = session.preparation === true;
  const emptyChat = !origin;
  const unread = session.unread === true;
  const dots: SessionDot[] = [];
  if (hasText || (!hasTask && !hasSpec)) dots.push(DOT_TEXT);
  if (hasTask) dots.push(DOT_TASK);
  if (hasSpec) dots.push(DOT_SPEC);
  if (preparation) dots.push(DOT_PREPARATION);
  if (session.safeMode) dots.push(DOT_SAFE);
  if (worktreeActive) dots.push(DOT_WORKTREE);
  else if (worktreeMissing) dots.push(DOT_WORKTREE_MISSING);

  return {
    title,
    plainText,
    taskChips,
    specChips,
    chips,
    dots,
    hasText,
    worktree,
    worktreeOrigin,
    worktreeActive,
    worktreeMerged,
    worktreeMissing,
    preparation,
    emptyChat,
    unread,
  };
}
