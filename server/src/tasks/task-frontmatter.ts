/** Типы и разбор файлов задач `.task-manager/`: YAML-frontmatter + Markdown-тело. */

export type TaskStatus = 'draft' | 'ready' | 'done';

export const DEFAULT_TASK_STATUS: TaskStatus = 'draft';

export const TASK_TYPES = [
  'feat',
  'fix',
  'docs',
  'chore',
  'refactor',
  'perf',
  'test',
  'style',
  'build',
  'ci',
  'revert',
] as const;

export type TaskType = (typeof TASK_TYPES)[number];

export const DEFAULT_TASK_TYPE: TaskType = 'chore';

export interface TaskCreateInput {
  title?: string;
  type?: string;
  scope?: string | null;
  priority?: unknown;
  spec?: unknown;
  status?: TaskStatus;
  worktree?: boolean;
  body?: string;
}

export interface TaskUpdateInput {
  status?: TaskStatus;
  worktree?: boolean;
  type?: string;
  scope?: string | null;
}

export interface TaskFrontmatterData {
  title?: string;
  /** Статус задачи из frontmatter; отсутствие — fallback по каталогу/`draft`. */
  status?: TaskStatus;
  /** Тип Conventional Commits; отсутствие в файле читается как `chore` в ProjectTask. */
  type?: TaskType;
  /** Область Conventional Commits (нормализованная строка) или null, если не задана. */
  scope: string | null;
  priority?: number;
  createdAt?: string;
  spec: string[];
  source?: string;
  externalId?: string | null;
  externalUrl?: string | null;
  worktree?: boolean;
}

export interface ParsedTaskFile {
  data: TaskFrontmatterData;
  body: string;
  hasFrontmatter: boolean;
}

export const TASK_DIR_NAME = '.task-manager';
export const TASK_STATUSES: TaskStatus[] = ['draft', 'ready', 'done'];
/** Легаси-каталоги статусов (`todo/` и `done/`): читаются как fallback, если в файле нет поля `status`. */
export const LEGACY_TASK_STATUS_DIRS: Array<{ dir: string; fallbackStatus: TaskStatus }> = [
  { dir: 'todo', fallbackStatus: 'draft' },
  { dir: 'done', fallbackStatus: 'done' },
];

/** Разбирает значение статуса; легаси-`todo` → `draft`; неизвестное/пустое → undefined. */
export function parseTaskStatus(value: unknown): TaskStatus | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'draft' || normalized === 'ready' || normalized === 'done') {
    return normalized;
  }
  if (normalized === 'todo') return 'draft';
  return undefined;
}

/** Нормализует статус задачи; легаси-`todo` читается как `draft`, неизвестное → `draft`. */
export function normalizeTaskStatus(value: unknown): TaskStatus {
  return parseTaskStatus(value) ?? DEFAULT_TASK_STATUS;
}
export const TASK_MAX_FILE_BYTES = 64 * 1024;
export const TASK_MAX_COUNT = 5000;
export const TASK_SCOPE_MAX_LENGTH = 40;

/** Приводит тип задачи к допустимому Conventional Commits; неизвестный/пустой → `chore`. */
export function normalizeTaskType(value: unknown): TaskType {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if ((TASK_TYPES as readonly string[]).includes(normalized)) {
      return normalized as TaskType;
    }
  }
  return DEFAULT_TASK_TYPE;
}

/** Нормализует scope: нижний регистр, допустимые символы `[a-z0-9._-]`; пусто → null. */
export function normalizeTaskScope(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let normalized = value.trim().toLowerCase();
  if (normalized.startsWith('(')) normalized = normalized.slice(1);
  if (normalized.endsWith(')')) normalized = normalized.slice(0, -1);
  normalized = normalized
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+/, '')
    .slice(0, TASK_SCOPE_MAX_LENGTH)
    .replace(/[-._]+$/, '');
  return normalized || null;
}

function normalizeLineEndings(value: string): string {
  return value.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

function splitTopLevelComma(value: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (quote) {
      current += char;
      if (char === '\\' && quote === '"' && index + 1 < value.length) {
        index += 1;
        current += value[index];
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === ',') {
      parts.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim() || parts.length > 0) parts.push(current);
  return parts;
}

function parseScalar(raw: string): string | number | boolean | null {
  const value = raw.trim();
  if (!value || value === 'null' || value === '~') return null;
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      return JSON.parse(value);
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  return value;
}

function parseInlineArray(raw: string): unknown[] {
  const inner = raw.trim().slice(1, -1).trim();
  if (!inner) return [];
  return splitTopLevelComma(inner).map((part) => parseScalar(part));
}

/**
 * Нормализует ссылки на спецификацию: массив или строка → массив путей внутри `.spec/`.
 * Принимает `.spec/<...>`, `/.spec/<...>` или `<раздел>/<файл>.md`, убирает дубли.
 */
export function normalizeSpecPaths(value: unknown): string[] {
  const rawList = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    if (typeof item !== 'string') continue;
    let normalized = item.trim().replace(/\\/g, '/');
    normalized = normalized
      .replace(/^\/?\.spec\//, '')
      .replace(/^\/+/, '')
      .replace(/\/+$/, '');
    if (!normalized) continue;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

export function normalizePriority(value: unknown): number {
  let numeric = Number.NaN;
  if (typeof value === 'number') {
    numeric = value;
  } else if (typeof value === 'string' && value.trim() !== '') {
    const match = /^-?\d+(?:\.\d+)?/.exec(value.trim());
    numeric = match ? Number(match[0]) : Number.NaN;
  }
  if (!Number.isFinite(numeric)) return 5;
  return Math.min(10, Math.max(1, Math.round(numeric)));
}

function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false;
  return Number.isFinite(Date.parse(value));
}

/**
 * Разбирает Markdown-файл задачи: frontmatter (если есть) и тело.
 * Поддерживает плоские поля (строки/числа/булевы) и списки (`spec` block/inline).
 */
export function parseTaskFrontmatter(content: string): ParsedTaskFile {
  const normalized = normalizeLineEndings(content);
  const lines = normalized.split('\n');
  if (lines[0]?.trim() !== '---') {
    return { data: { spec: [], scope: null }, body: normalized, hasFrontmatter: false };
  }
  let closingIndex = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].trim() === '---') {
      closingIndex = index;
      break;
    }
  }
  if (closingIndex === -1) {
    return { data: { spec: [], scope: null }, body: normalized, hasFrontmatter: false };
  }

  const raw: Record<string, unknown> = {};
  const fmLines = lines.slice(1, closingIndex);
  for (let index = 0; index < fmLines.length; index += 1) {
    const line = fmLines[index];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (line.startsWith(' ') || line.startsWith('\t')) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    if (!key) continue;
    const rest = line.slice(colon + 1).trim();
    if (!rest) {
      const items: unknown[] = [];
      let cursor = index + 1;
      while (cursor < fmLines.length) {
        const nextLine = fmLines[cursor];
        const nextTrim = nextLine.trim();
        if (!nextTrim) {
          cursor += 1;
          continue;
        }
        if (!/^[-*]\s+/.test(nextTrim) || !/^\s/.test(nextLine)) break;
        items.push(parseScalar(nextTrim.replace(/^[-*]\s+/, '')));
        cursor += 1;
      }
      if (items.length > 0) {
        raw[key] = items;
        index = cursor - 1;
      } else {
        raw[key] = null;
      }
      continue;
    }
    if (rest.startsWith('[') && rest.endsWith(']')) {
      raw[key] = parseInlineArray(rest);
      continue;
    }
    raw[key] = parseScalar(rest);
  }

  const data: TaskFrontmatterData = {
    spec: normalizeSpecPaths(raw.spec),
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : undefined,
    status: parseTaskStatus(raw.status),
    type:
      raw.type === undefined || raw.type === null || raw.type === ''
        ? undefined
        : normalizeTaskType(raw.type),
    scope: normalizeTaskScope(raw.scope),
    priority: raw.priority === undefined || raw.priority === null ? undefined : normalizePriority(raw.priority),
    createdAt: isValidDate(raw.createdAt) ? raw.createdAt : undefined,
    source: typeof raw.source === 'string' && raw.source.trim() ? raw.source.trim() : undefined,
    externalId:
      typeof raw.externalId === 'string' && raw.externalId.trim() ? raw.externalId.trim() : null,
    externalUrl:
      typeof raw.externalUrl === 'string' && raw.externalUrl.trim() ? raw.externalUrl.trim() : null,
    worktree: raw.worktree === true || raw.worktree === 'true',
  };

  return {
    data,
    body: lines.slice(closingIndex + 1).join('\n'),
    hasFrontmatter: true,
  };
}

function formatYamlString(value: string): string {
  if (/^[A-Za-z0-9\u0400-\u04FF][A-Za-z0-9\u0400-\u04FF ._()\-/]*$/.test(value)) {
    return value;
  }
  return JSON.stringify(value);
}

/** Сериализует шаблон файла новой задачи (frontmatter + пустое тело). */
export function serializeNewTaskFile(input: {
  title: string;
  priority: number;
  createdAt: string;
  spec: string[];
  status?: string;
  worktree?: boolean;
  type?: string;
  scope?: string | null;
  body?: string;
}): string {
  const lines = ['---', `title: ${formatYamlString(input.title)}`];
  if (input.type !== undefined) {
    lines.push(`type: ${normalizeTaskType(input.type)}`);
  }
  const scope = normalizeTaskScope(input.scope);
  if (scope) {
    lines.push(`scope: ${scope}`);
  }
  lines.push(`status: ${normalizeTaskStatus(input.status)}`);
  lines.push(
    `priority: ${normalizePriority(input.priority)}`,
    `createdAt: ${input.createdAt}`,
  );
  if (input.spec.length > 0) {
    lines.push('spec:');
    for (const specPath of input.spec) {
      lines.push(`  - ${formatYamlString(specPath)}`);
    }
  } else {
    lines.push('spec: []');
  }
  if (input.worktree === true) {
    lines.push('worktree: true');
  }
  lines.push('---');
  if (typeof input.body === 'string' && input.body.trim()) {
    const body = normalizeLineEndings(input.body).replace(/^\n+/, '').trimEnd();
    lines.push('', body);
    return `${lines.join('\n')}\n`;
  }
  lines.push('');
  return lines.join('\n');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Точечно меняет/удаляет поле frontmatter файла задачи, сохраняя остальные
 * поля, тело и переводы строк. `value === null` удаляет поле. Если
 * frontmatter отсутствует и нужно задать значение — добавляет минимальный.
 */
export function setTaskMetaFieldInContent(
  content: string,
  field: string,
  value: string | null,
): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const normalized = normalizeLineEndings(content);
  const lines = normalized.split('\n');
  const fieldLine = value === null ? null : `${field}: ${value}`;

  if (lines[0]?.trim() !== '---') {
    if (fieldLine === null) return content;
    return ['---', fieldLine, '---', '', normalized].join(eol);
  }
  let closingIndex = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].trim() === '---') {
      closingIndex = index;
      break;
    }
  }
  if (closingIndex === -1) {
    if (fieldLine === null) return content;
    return ['---', fieldLine, '---', '', normalized].join(eol);
  }

  const fieldRe = new RegExp(`^${escapeRegExp(field)}\\s*:`);
  let foundIndex = -1;
  for (let index = 1; index < closingIndex; index += 1) {
    if (fieldRe.test(lines[index])) {
      foundIndex = index;
      break;
    }
  }
  if (foundIndex !== -1) {
    if (fieldLine === null) {
      lines.splice(foundIndex, 1);
      return lines.join(eol);
    }
    if (lines[foundIndex] === fieldLine) return content;
    lines[foundIndex] = fieldLine;
    return lines.join(eol);
  }
  if (fieldLine !== null) {
    lines.splice(closingIndex, 0, fieldLine);
  }
  return lines.join(eol);
}

/**
 * Точечно меняет поле `worktree` во frontmatter файла задачи, сохраняя
 * остальные поля, тело и переводы строк. Если frontmatter отсутствует и
 * нужно включить флаг — добавляет минимальный frontmatter.
 */
export function setTaskWorktreeInContent(content: string, worktree: boolean): string {
  if (!worktree) {
    const lines = normalizeLineEndings(content).split('\n');
    const hasFrontmatter =
      lines[0]?.trim() === '---' && lines.slice(1).some((line) => line.trim() === '---');
    if (!hasFrontmatter) return content;
  }
  return setTaskMetaFieldInContent(content, 'worktree', worktree ? 'true' : 'false');
}
