import type { SessionAttachmentKind, SessionAttachmentMeta } from '../../shared/types';

/** Лимит OpenCode на одно вложение — 20 МиБ. */
export const MAX_ATTACHMENT_SIZE_BYTES = 20 * 1024 * 1024;
export const MAX_ATTACHMENT_SIZE_LABEL = '20 МиБ';

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

const IMAGE_EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

const TEXT_EXT_TO_MIME: Record<string, string> = {
  txt: 'text/plain',
  text: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  mdx: 'text/markdown',
  json: 'application/json',
  jsonc: 'application/json',
  json5: 'application/json',
  html: 'text/html',
  htm: 'text/html',
  xml: 'application/xml',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  toml: 'application/toml',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  css: 'text/css',
  scss: 'text/x-scss',
  less: 'text/x-less',
  js: 'text/javascript',
  mjs: 'text/javascript',
  cjs: 'text/javascript',
  jsx: 'text/javascript',
  ts: 'text/plain',
  tsx: 'text/plain',
  sql: 'application/sql',
  sh: 'application/x-sh',
  bash: 'application/x-sh',
  ps1: 'text/plain',
  bat: 'text/plain',
  cmd: 'text/plain',
};

const TEXT_APPLICATION_MIMES = new Set([
  'application/json',
  'application/jsonc',
  'application/xml',
  'application/javascript',
  'application/x-javascript',
  'application/typescript',
  'application/x-typescript',
  'application/x-yaml',
  'application/yaml',
  'application/toml',
  'application/sql',
  'application/x-sh',
  'application/x-httpd-php',
  'application/x-python-code',
]);

/** Расширения текстовых файлов (UTF-8), поддерживаемых вложениями. */
const TEXT_EXTENSIONS = new Set([
  'txt',
  'text',
  'md',
  'markdown',
  'mdx',
  'json',
  'jsonc',
  'json5',
  'js',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'tsx',
  'mts',
  'cts',
  'css',
  'scss',
  'sass',
  'less',
  'html',
  'htm',
  'xml',
  'yaml',
  'yml',
  'toml',
  'ini',
  'cfg',
  'conf',
  'env',
  'gitignore',
  'gitattributes',
  'editorconfig',
  'csv',
  'tsv',
  'log',
  'sh',
  'bash',
  'zsh',
  'ps1',
  'bat',
  'cmd',
  'py',
  'rb',
  'php',
  'java',
  'kt',
  'kts',
  'c',
  'h',
  'cc',
  'cpp',
  'cxx',
  'hpp',
  'cs',
  'go',
  'rs',
  'swift',
  'scala',
  'lua',
  'r',
  'sql',
  'dockerfile',
  'makefile',
  'gradle',
  'properties',
  'graphql',
  'gql',
  'proto',
  'vue',
  'svelte',
]);

export interface AttachmentValidationInput {
  name: string;
  mime?: string | null;
  size: number;
}

export type AttachmentValidationResult =
  | {
      ok: true;
      name: string;
      kind: SessionAttachmentKind;
      mime: string;
    }
  | {
      ok: false;
      code: 'empty' | 'too_large' | 'unsupported';
      error: string;
    };

function normalizeMime(mime: string | null | undefined): string {
  return (mime ?? '').split(';')[0].trim().toLowerCase();
}

function fileExtension(name: string): string {
  const base = (name ?? '').replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? '';
  if (!base) return '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return base.toLowerCase();
  return base.slice(dot + 1).toLowerCase();
}

/** Безопасное имя файла для метаданных и заголовка Content-Disposition (без путей и управляющих символов). */
export function sanitizeAttachmentName(name: string): string {
  const raw = (name ?? '').replace(/\\/g, '/');
  const base = raw.split('/').filter(Boolean).pop() ?? '';
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_')
    .trim()
    .slice(0, 200);
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : 'file';
}

/** Тип вложения по MIME/имени файла или null, если формат не поддерживается. */
export function resolveAttachmentKind(
  name: string,
  mime?: string | null,
): SessionAttachmentKind | null {
  const normalized = normalizeMime(mime);
  const ext = fileExtension(sanitizeAttachmentName(name));
  // SVG — не растровое изображение и может содержать скрипты: не принимаем.
  if (normalized === 'image/svg+xml' || ext === 'svg') return null;
  if (IMAGE_MIMES.has(normalized)) return 'image';
  if (normalized === 'application/pdf') return 'pdf';
  if (normalized.startsWith('text/')) return 'text';
  if (TEXT_APPLICATION_MIMES.has(normalized)) return 'text';

  // Пустой/обобщённый MIME (часто у .md и других файлов из буфера/проводника) —
  // определяем тип по расширению.
  if (normalized && normalized !== 'application/octet-stream') return null;
  if (IMAGE_EXT_TO_MIME[ext]) return 'image';
  if (ext === 'pdf') return 'pdf';
  if (TEXT_EXTENSIONS.has(ext)) return 'text';
  return null;
}

/** Канонический MIME для сохранения и отдачи вложения. */
export function resolveAttachmentMime(
  name: string,
  mime: string | null | undefined,
  kind: SessionAttachmentKind,
): string {
  const normalized = normalizeMime(mime);
  if (normalized === 'image/jpg') return 'image/jpeg';
  if (normalized && normalized !== 'application/octet-stream') return normalized;
  const ext = fileExtension(sanitizeAttachmentName(name));
  if (kind === 'image') return IMAGE_EXT_TO_MIME[ext] ?? 'image/png';
  if (kind === 'pdf') return 'application/pdf';
  if (kind === 'text') return TEXT_EXT_TO_MIME[ext] ?? 'text/plain';
  return 'application/octet-stream';
}

/** Проверяет файл по тем же правилам, что и сервер (размер и поддерживаемый тип). */
export function validateAttachmentCandidate(
  input: AttachmentValidationInput,
): AttachmentValidationResult {
  const name = sanitizeAttachmentName(input.name);
  const size = Number.isFinite(input.size) ? input.size : 0;
  if (size <= 0) {
    return { ok: false, code: 'empty', error: 'Файл пустой' };
  }
  if (size > MAX_ATTACHMENT_SIZE_BYTES) {
    return { ok: false, code: 'too_large', error: `Файл больше ${MAX_ATTACHMENT_SIZE_LABEL}` };
  }
  const kind = resolveAttachmentKind(name, input.mime);
  if (!kind) {
    return { ok: false, code: 'unsupported', error: 'Формат файла не поддерживается' };
  }
  return {
    ok: true,
    name,
    kind,
    mime: resolveAttachmentMime(name, input.mime, kind),
  };
}

/** Человекочитаемый размер файла: «512 Б», «1,5 КБ», «2 МБ». */
export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б';
  if (bytes < 1024) return `${Math.round(bytes)} Б`;
  const format = (value: number) => Number(value.toFixed(1)).toString().replace('.', ',');
  if (bytes < 1024 * 1024) return `${format(bytes / 1024)} КБ`;
  return `${format(bytes / (1024 * 1024))} МБ`;
}

export function toAttachmentMeta(item: SessionAttachmentMeta): SessionAttachmentMeta {
  return {
    id: item.id,
    name: item.name,
    mime: item.mime,
    size: item.size,
    kind: item.kind,
  };
}

interface TransferFileListLike {
  length?: number;
  [index: number]: File;
}

interface TransferItemLike {
  kind?: string;
  getAsFile?: () => File | null;
}

/**
 * Достаёт файлы из буфера обмена/перетаскивания: сначала `files`, затем
 * `items` с `kind === 'file'` (скриншоты из буфера часто есть только в items).
 */
export function collectTransferFiles(data: {
  files?: TransferFileListLike | ReadonlyArray<File> | null;
  items?: ArrayLike<TransferItemLike> | null;
} | null | undefined): File[] {
  if (!data) return [];
  const result: File[] = [];
  const files = data.files;
  if (files) {
    const list = Array.from(files as ArrayLike<File>);
    for (const file of list) {
      if (file) result.push(file);
    }
  }
  if (result.length > 0) return result;
  const items = data.items;
  if (items) {
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (!item || item.kind !== 'file') continue;
      const file = item.getAsFile?.();
      if (file) result.push(file);
    }
  }
  return result;
}
