import type { MessageAction } from '@/shared/types';

export interface ToolInputField {
  key: string;
  label: string;
  value: string;
  multiline: boolean;
}

export interface ToolInputDisplay {
  summary: string;
  shell?: string;
  command?: string;
  fields: ToolInputField[];
}

const FIELD_LABELS: Record<string, string> = {
  path: 'Путь',
  filepath: 'Файл',
  file_path: 'Файл',
  file: 'Файл',
  filename: 'Файл',
  pattern: 'Шаблон',
  include: 'Фильтр',
  exclude: 'Исключить',
  command: 'Команда',
  cmd: 'Команда',
  script: 'Скрипт',
  description: 'Описание',
  content: 'Содержимое',
  oldstring: 'Было',
  newstring: 'Стало',
  old_string: 'Было',
  new_string: 'Стало',
  offset: 'Смещение',
  limit: 'Лимит',
  timeout: 'Таймаут',
  workdir: 'Рабочая директория',
  cwd: 'Рабочая директория',
  url: 'URL',
  query: 'Запрос',
  recursive: 'Рекурсивно',
  prompt: 'Запрос',
  task: 'Задача',
  subagent_type: 'Агент',
  todos: 'Задачи',
  exit: 'Код выхода',
  exit_code: 'Код выхода',
  truncated: 'Обрезано',
  matches: 'Совпадений',
  count: 'Количество',
  status: 'Статус',
};

const PATH_KEYS = new Set([
  'path',
  'filepath',
  'file_path',
  'file',
  'filename',
  'workdir',
  'cwd',
  'directory',
  'dir',
  'root',
  'target',
]);

const CONTENT_KEYS = new Set([
  'content',
  'oldstring',
  'newstring',
  'old_string',
  'new_string',
  'patch',
  'diff',
  'text',
  'body',
  'script',
]);

const SHELL_TOOL_NAMES = new Set([
  'shell',
  'bash',
  'sh',
  'zsh',
  'fish',
  'cmd',
  'powershell',
  'pwsh',
  'terminal',
]);

const SHELL_INPUT_KEYS = ['command', 'cmd', 'script'];
const SHELL_FIELD_KEYS = new Set([
  'command',
  'cmd',
  'script',
  'shell',
  'interpreter',
  'executable',
  'program',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, '/');
}

function isWindowsPath(value: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(value) || value.includes('\\');
}

/** Убирает префикс pwd из полного пути, оставляя путь относительно корня проекта. */
export function stripPwdFromPath(value: string, pwd?: string | null): string {
  if (!pwd) return value;
  const pwdNormalized = normalizeSlashes(pwd.trim()).replace(/\/+$/, '');
  if (!pwdNormalized) return value;
  const valueNormalized = normalizeSlashes(value.trim());
  const valueWithoutTrailingSlash = valueNormalized.replace(/\/+$/, '');
  if (!valueWithoutTrailingSlash) return value;

  const caseInsensitive = isWindowsPath(pwdNormalized) || isWindowsPath(valueNormalized);
  const comparablePwd = caseInsensitive ? pwdNormalized.toLowerCase() : pwdNormalized;
  const comparableValue = caseInsensitive
    ? valueWithoutTrailingSlash.toLowerCase()
    : valueWithoutTrailingSlash;

  if (comparableValue === comparablePwd) return '.';
  if (comparableValue.startsWith(`${comparablePwd}/`)) {
    return valueWithoutTrailingSlash.slice(pwdNormalized.length + 1);
  }
  return value;
}

function isPathKey(key: string): boolean {
  const lower = key.toLowerCase();
  return PATH_KEYS.has(lower) || lower.endsWith('path');
}

function fieldLabel(key: string): string {
  return FIELD_LABELS[key.toLowerCase()] ?? key;
}

function stringifyFieldValue(value: unknown, key: string, pwd?: string | null): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') {
    return isPathKey(key) ? stripPwdFromPath(value, pwd) : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function isMultilineField(key: string, value: string): boolean {
  return (
    value.includes('\n') ||
    value.length > 120 ||
    CONTENT_KEYS.has(key.toLowerCase())
  );
}

function recordToFields(
  record: Record<string, unknown>,
  pwd?: string | null,
  skipKeys?: Set<string>,
): ToolInputField[] {
  const fields: ToolInputField[] = [];
  for (const [key, rawValue] of Object.entries(record)) {
    if (skipKeys?.has(key.toLowerCase())) continue;
    if (rawValue === undefined || rawValue === null) continue;
    const value = stringifyFieldValue(rawValue, key, pwd);
    if (value === '') continue;
    fields.push({
      key,
      label: fieldLabel(key),
      value,
      multiline: isMultilineField(key, value),
    });
  }
  return fields;
}

function normalizeShellName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/^["']|["']$/g, '');
  if (!trimmed) return null;
  const base = trimmed.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  if (!base) return null;
  if (base === 'pwsh' || base === 'pwsh.exe' || base === 'powershell' || base === 'powershell.exe') {
    return 'powershell';
  }
  if (base === 'cmd' || base === 'cmd.exe') return 'cmd';
  if (base === 'bash' || base === 'bash.exe' || base === 'git-bash' || base === 'git-bash.exe') {
    return 'bash';
  }
  if (base === 'sh' || base === 'sh.exe' || base === 'dash') return 'sh';
  if (base === 'zsh' || base === 'zsh.exe') return 'zsh';
  if (base === 'fish' || base === 'fish.exe') return 'fish';
  return null;
}

function detectShell(
  action: MessageAction,
  input: Record<string, unknown> | null,
  pwd?: string | null,
): string {
  const explicitCandidates: unknown[] = [
    input?.shell,
    input?.interpreter,
    input?.executable,
    input?.program,
    action.metadata?.shell,
    action.metadata?.interpreter,
    action.tool,
  ];
  for (const candidate of explicitCandidates) {
    const shell = normalizeShellName(candidate);
    if (shell) return shell;
  }

  const toolName = action.tool.trim().toLowerCase();
  if (toolName === 'shell_client') return 'powershell';
  if (
    (pwd && isWindowsPath(pwd)) ||
    (input && typeof input.path === 'string' && isWindowsPath(input.path)) ||
    (input && typeof input.workdir === 'string' && isWindowsPath(input.workdir))
  ) {
    return 'powershell';
  }
  return 'bash';
}

function parseToolInput(input: unknown): {
  record: Record<string, unknown> | null;
  rawText: string | null;
} {
  if (isRecord(input)) return { record: input, rawText: null };
  if (typeof input !== 'string') return { record: null, rawText: null };
  const trimmed = input.trim();
  if (!trimmed) return { record: null, rawText: null };
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed)) return { record: parsed, rawText: null };
    } catch {
      // Во время стриминга входа JSON может быть ещё неполным.
    }
  }
  return { record: null, rawText: input };
}

function getShellCommand(
  input: Record<string, unknown> | null,
  rawText: string | null,
): string | null {
  if (input) {
    for (const key of SHELL_INPUT_KEYS) {
      const value = input[key];
      if (typeof value === 'string' && value.trim()) return value;
    }
  }
  if (rawText && !/^\s*[{[]/.test(rawText)) return rawText;
  return null;
}

function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function buildSummary(
  toolName: string,
  fields: ToolInputField[],
): string {
  const find = (...keys: string[]) => {
    for (const key of keys) {
      const lower = key.toLowerCase();
      const field = fields.find((candidate) => candidate.key.toLowerCase() === lower);
      if (field?.value) return field.value;
    }
    return '';
  };

  if (toolName === 'grep' || toolName === 'glob') {
    const pattern = find('pattern');
    const path = find('path');
    if (pattern) return path ? `${pattern} · ${path}` : pattern;
  }

  if (
    toolName === 'read' ||
    toolName === 'write' ||
    toolName === 'edit' ||
    toolName === 'patch' ||
    toolName === 'apply_patch'
  ) {
    const path = find('filePath', 'file_path', 'path', 'file', 'filename');
    if (path) return path;
  }

  if (
    toolName === 'webfetch' ||
    toolName === 'web_fetch' ||
    toolName === 'websearch' ||
    toolName === 'web_search'
  ) {
    const target = find('url', 'query');
    if (target) return target;
  }

  const first = fields.find((field) => field.value.trim());
  return first ? singleLine(first.value) : '';
}

export function formatToolInput(
  action: MessageAction,
  pwd?: string | null,
): ToolInputDisplay {
  const toolName = action.tool.trim().toLowerCase();
  const { record, rawText } = parseToolInput(action.input);
  const shellLike =
    SHELL_TOOL_NAMES.has(toolName) ||
    Boolean(
      record &&
        typeof record.command === 'string' &&
        !record.path &&
        !record.filePath &&
        !record.file_path,
    );

  if (shellLike) {
    const shell = detectShell(action, record, pwd);
    const command = getShellCommand(record, rawText);
    const fields = record ? recordToFields(record, pwd, SHELL_FIELD_KEYS) : [];
    if (rawText && !command) {
      fields.unshift({
        key: 'input',
        label: 'Исходные данные',
        value: rawText,
        multiline: rawText.includes('\n') || rawText.length > 120,
      });
    }
    const summary = command ? `${shell} · ${singleLine(command)}` : shell;
    return {
      summary,
      shell,
      ...(command !== null ? { command } : {}),
      fields,
    };
  }

  const fields = record
    ? recordToFields(record, pwd)
    : rawText
      ? [
          {
            key: 'input',
            label: 'Исходные данные',
            value: rawText,
            multiline: rawText.includes('\n') || rawText.length > 120,
          },
        ]
      : [];
  return {
    summary: buildSummary(toolName, fields),
    fields,
  };
}

export function formatMetadataFields(
  metadata: Record<string, unknown> | undefined | null,
  pwd?: string | null,
): ToolInputField[] {
  if (!metadata) return [];
  return recordToFields(metadata, pwd);
}
