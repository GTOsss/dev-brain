import {
  TASK_TYPES,
  type ProjectTask,
  type TaskStatus,
  type TaskType,
} from '@/shared/types';
import { normalizeSpecRelativePath } from '@/modules/spec/links';

export interface ParsedTaskFrontmatter {
  title?: string;
  status?: TaskStatus;
  type?: TaskType;
  scope?: string | null;
  priority?: number;
  createdAt?: string;
  spec: string[];
  source?: string;
  externalId?: string | null;
  externalUrl?: string | null;
  worktree?: boolean;
}

export function normalizeTaskStatusInput(value: unknown): TaskStatus | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  if (
    normalized === 'draft' ||
    normalized === 'ready' ||
    normalized === 'in-progress' ||
    normalized === 'done'
  ) {
    return normalized;
  }
  return undefined;
}

export function normalizeTaskTypeInput(value: unknown): TaskType {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if ((TASK_TYPES as readonly string[]).includes(normalized)) {
      return normalized as TaskType;
    }
  }
  return 'chore';
}

export function normalizeTaskScopeInput(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let normalized = value.trim().toLowerCase();
  if (normalized.startsWith('(')) normalized = normalized.slice(1);
  if (normalized.endsWith(')')) normalized = normalized.slice(0, -1);
  normalized = normalized
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+/, '')
    .slice(0, 40)
    .replace(/[-._]+$/, '');
  return normalized || null;
}

function splitList(raw: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (quote) {
      current += char;
      if (char === '\\' && quote === '"' && index + 1 < raw.length) {
        index += 1;
        current += raw[index];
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

export function normalizeSpecPathsInput(value: unknown): string[] {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const normalized = normalizeSpecRelativePath(item);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

function clampPriority(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  let numeric = Number.NaN;
  if (typeof value === 'number') {
    numeric = value;
  } else {
    const match = /^-?\d+(?:\.\d+)?/.exec(String(value).trim());
    numeric = match ? Number(match[0]) : Number.NaN;
  }
  if (!Number.isFinite(numeric)) return 5;
  return Math.min(10, Math.max(1, Math.round(numeric)));
}

/** Клиентский разбор frontmatter задачи (для живого обновления шапки/списка без запроса). */
export function parseTaskFrontmatter(content: string): {
  data: ParsedTaskFrontmatter;
  body: string;
  hasFrontmatter: boolean;
} {
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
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
      const inner = rest.slice(1, -1).trim();
      raw[key] = inner ? splitList(inner).map((part) => parseScalar(part)) : [];
      continue;
    }
    raw[key] = parseScalar(rest);
  }

  const createdAt =
    typeof raw.createdAt === 'string' && Number.isFinite(Date.parse(raw.createdAt))
      ? raw.createdAt
      : undefined;

  return {
    data: {
      title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : undefined,
      status: normalizeTaskStatusInput(raw.status),
      type:
        raw.type === undefined || raw.type === null || raw.type === ''
          ? undefined
          : normalizeTaskTypeInput(raw.type),
      scope: normalizeTaskScopeInput(raw.scope),
      priority: clampPriority(raw.priority),
      createdAt,
      spec: normalizeSpecPathsInput(raw.spec),
      source: typeof raw.source === 'string' && raw.source.trim() ? raw.source.trim() : undefined,
      externalId:
        typeof raw.externalId === 'string' && raw.externalId.trim()
          ? raw.externalId.trim()
          : null,
      externalUrl:
        typeof raw.externalUrl === 'string' && raw.externalUrl.trim()
          ? raw.externalUrl.trim()
          : null,
      worktree: raw.worktree === true || raw.worktree === 'true',
    },
    body: lines.slice(closingIndex + 1).join('\n'),
    hasFrontmatter: true,
  };
}

/** Обновляет метаданные задачи из содержимого открытого md-файла (сохраняя id/path/исполнителя). */
export function applyTaskContentToMeta(task: ProjectTask, content: string): ProjectTask {
  const parsed = parseTaskFrontmatter(content);
  if (!parsed.hasFrontmatter) return task;
  const parsedStatus = parsed.data.status ?? 'draft';
  // Эффективный статус «В работе» задаётся сервером по активной AI-сессии:
  // правка frontmatter в буфере не должна временно его сбрасывать (кроме `done`).
  const status: TaskStatus =
    task.executingSession && parsedStatus !== 'done' ? 'in-progress' : parsedStatus;
  return {
    ...task,
    title: parsed.data.title || task.id,
    status,
    type: normalizeTaskTypeInput(parsed.data.type),
    scope: normalizeTaskScopeInput(parsed.data.scope),
    priority: parsed.data.priority ?? 5,
    createdAt: parsed.data.createdAt ?? task.createdAt,
    spec: parsed.data.spec,
    source: parsed.data.source || 'local',
    externalId: parsed.data.externalId ?? null,
    externalUrl: parsed.data.externalUrl ?? null,
    worktree: parsed.data.worktree === true,
    hasBody: parsed.body.trim().length > 0,
    executingSession: parsedStatus === 'done' ? null : task.executingSession ?? null,
    // Признак выполнения в worktree приходит с сервера; локальная правка основной
    // папки в `done`/активное выполнение его скрывает (приоритет статуса).
    worktreeDone:
      parsedStatus === 'done' || (task.executingSession && parsedStatus !== 'done')
        ? null
        : task.worktreeDone ?? null,
  };
}

/** Строка frontmatter `title:` в файле задачи — для позиционирования курсора при создании. */
export function findTitleLineColumn(content: string): { line: number; column: number } {
  const lines = content.split(/\r?\n/);
  for (let index = 0; index < Math.min(lines.length, 20); index += 1) {
    const match = /^title:\s*/.exec(lines[index]);
    if (match) {
      return { line: index + 1, column: match[0].length + 1 };
    }
  }
  return { line: 1, column: 1 };
}
