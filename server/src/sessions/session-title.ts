/**
 * Утилиты заголовков AI-сессий: ссылки-токены `/.spec/...` и `/.task-manager/...`
 * не должны попадать в читаемые названия (заголовок-заглушка, taskTitle для
 * ветки/коммита, sessionTitle в шаблоне сообщения).
 */

export const SESSION_REF_TOKEN_RE =
  /\/\.spec\/(?:[^\s]*?\.md|[^\s]+)|\/\.task-manager\/[^\s]+?\.md/g;

const MAX_TITLE_LENGTH = 80;

/** Заглушка для taskTitle ручного worktree, когда осмысленного названия ещё нет. */
export const MANUAL_WORKTREE_TITLE_FALLBACK = 'Изменения сессии';

/** Является ли заголовок сессии пустым/служебным (не годен как имя задачи/ветки). */
export function isPlaceholderSessionTitle(title: string | null | undefined): boolean {
  const value = (title ?? '').trim();
  return !value || value === 'Новая сессия' || /^задача\s+\S+$/i.test(value);
}

/** Читаемое имя файла/раздела спецификации из пути `.spec/` для заголовка-заглушки. */
export function formatSpecTitleName(relativePath: string): string {
  const segments = relativePath.split('/').filter(Boolean);
  const last = segments[segments.length - 1] ?? relativePath;
  return (
    last
      .replace(/\.md$/i, '')
      .replace(/^\s*\d+(?:[._-]\d+)*[._\s-]+/, '')
      .replace(/[-_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || relativePath
  );
}

/** Заголовок-заглушка из первого сообщения: без сырых токенов `/.spec/...` и `/.task-manager/...`. */
export function buildFallbackSessionTitle(content: string): string {
  const readable = (content ?? '')
    .replace(SESSION_REF_TOKEN_RE, (token) => {
      if (token.startsWith('/.task-manager/')) {
        const relativePath = token.replace(/^\/+/, '');
        const segments = relativePath.split('/').filter(Boolean);
        const fileName = segments[segments.length - 1] ?? relativePath;
        const id = fileName.replace(/\.md$/i, '');
        return `задача ${id}`;
      }
      return formatSpecTitleName(token.replace(/^\/\.spec\//, ''));
    })
    .replace(/\s+/g, ' ')
    .trim();
  if (!readable) return '';
  return readable.length > 50 ? `${readable.slice(0, 50)}…` : readable;
}

/** Убирает из текста токены-ссылки на `.spec/`/`.task-manager/` и схлопывает пробелы. */
export function stripSessionRefTokens(content: string | null | undefined): string {
  return (content ?? '')
    .replace(SESSION_REF_TOKEN_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Очищенный заголовок сессии без сырых чипов путей. */
export function cleanSessionTitle(title: string | null | undefined): string {
  return stripSessionRefTokens(title);
}

function truncateTitle(value: string): string {
  return value.length > MAX_TITLE_LENGTH
    ? `${value.slice(0, MAX_TITLE_LENGTH - 1)}…`
    : value;
}

/**
 * taskTitle для ручного worktree без задачи: очищенный заголовок сессии;
 * если он пустой или это заглушка («Новая сессия» / «Задача <id>») —
 * читаемый текст первого сообщения без токенов-ссылок, иначе «Изменения сессии».
 */
export function resolveManualWorktreeTaskTitle(input: {
  title?: string | null;
  originText?: string | null;
}): string {
  const cleaned = cleanSessionTitle(input.title);
  if (!isPlaceholderSessionTitle(cleaned)) return truncateTitle(cleaned);
  const fromOrigin = stripSessionRefTokens(input.originText ?? '');
  if (fromOrigin) return truncateTitle(fromOrigin);
  return MANUAL_WORKTREE_TITLE_FALLBACK;
}
