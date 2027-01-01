import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';

export type SessionAttachmentKind = 'image' | 'pdf' | 'text' | 'file';

/** Метаданные вложения в `messages.meta.attachments` и ответах REST. */
export interface SessionAttachmentMeta {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: SessionAttachmentKind;
}

/** Вложение сессии, загруженное на сервер. */
export interface SessionAttachment extends SessionAttachmentMeta {
  sessionId: string;
}

/** Sidecar-метаданные на диске (`<DATA_DIR>/session-attachments/<sessionId>/<attachmentId>/meta.json`). */
export interface StoredSessionAttachmentMeta extends SessionAttachment {
  createdAt: number;
  sent?: boolean;
}

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAX_ATTACHMENT_SIZE_LABEL = '20 МиБ';
/** Сколько живут неотправленные (осиротевшие) загрузки. */
export const ATTACHMENT_TTL_MS = 24 * 60 * 60 * 1000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

export function isAttachmentUuid(value: string | null | undefined): boolean {
  return typeof value === 'string' && UUID_RE.test(value);
}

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

/** Безопасное оригинальное имя файла (никогда не используется как путь на диске). */
export function sanitizeAttachmentName(name: string): string {
  const raw = (name ?? '').replace(/\\/g, '/');
  const base = raw.split('/').filter(Boolean).pop() ?? '';
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_')
    .trim()
    .slice(0, 200);
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : 'file';
}

export function resolveAttachmentKind(
  name: string,
  mime?: string | null,
): SessionAttachmentKind | null {
  const normalized = normalizeMime(mime);
  const ext = fileExtension(sanitizeAttachmentName(name));
  // SVG не является растровым изображением и может содержать скрипты.
  if (normalized === 'image/svg+xml' || ext === 'svg') return null;
  if (IMAGE_MIMES.has(normalized)) return 'image';
  if (normalized === 'application/pdf') return 'pdf';
  if (normalized.startsWith('text/')) return 'text';
  if (TEXT_APPLICATION_MIMES.has(normalized)) return 'text';
  if (normalized && normalized !== 'application/octet-stream') return null;
  if (IMAGE_EXT_TO_MIME[ext]) return 'image';
  if (ext === 'pdf') return 'pdf';
  if (TEXT_EXTENSIONS.has(ext)) return 'text';
  return null;
}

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

export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б';
  if (bytes < 1024) return `${Math.round(bytes)} Б`;
  const format = (value: number) => Number(value.toFixed(1)).toString().replace('.', ',');
  if (bytes < 1024 * 1024) return `${format(bytes / 1024)} КБ`;
  return `${format(bytes / (1024 * 1024))} МБ`;
}

export type AttachmentValidationResult =
  | { ok: true; name: string; kind: SessionAttachmentKind; mime: string; size: number }
  | { ok: false; code: 'empty' | 'too_large' | 'unsupported'; error: string };

export function validateAttachmentCandidate(input: {
  name: string;
  mime?: string | null;
  size: number;
}): AttachmentValidationResult {
  const name = sanitizeAttachmentName(input.name);
  const size = Number.isFinite(input.size) ? input.size : 0;
  if (size <= 0) return { ok: false, code: 'empty', error: 'Файл пустой' };
  if (size > MAX_ATTACHMENT_BYTES) {
    return {
      ok: false,
      code: 'too_large',
      error: `Файл больше ${MAX_ATTACHMENT_SIZE_LABEL}`,
    };
  }
  const kind = resolveAttachmentKind(name, input.mime);
  if (!kind) return { ok: false, code: 'unsupported', error: 'Формат файла не поддерживается' };
  return {
    ok: true,
    name,
    kind,
    mime: resolveAttachmentMime(name, input.mime, kind),
    size,
  };
}

/**
 * Декодирует base64 из тела загрузки (допускается data:-URL) и проверяет
 * размер по лимиту OpenCode до записи на диск.
 */
export function decodeAttachmentBase64(dataBase64: string): Buffer {
  const raw = (dataBase64 ?? '').trim();
  if (!raw) throw new BadRequestException('Файл пустой');
  const commaIndex = raw.startsWith('data:') ? raw.indexOf(',') : -1;
  const payload = commaIndex >= 0 ? raw.slice(commaIndex + 1) : raw;
  const compact = payload.replace(/\s+/g, '');
  if (!compact) throw new BadRequestException('Файл пустой');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact) || compact.length % 4 === 1) {
    throw new BadRequestException('Некорректные данные файла');
  }
  const padding = compact.endsWith('==') ? 2 : compact.endsWith('=') ? 1 : 0;
  const estimatedBytes = Math.floor((compact.length * 3) / 4) - padding;
  if (estimatedBytes > MAX_ATTACHMENT_BYTES) {
    throw new PayloadTooLargeException(`Файл больше ${MAX_ATTACHMENT_SIZE_LABEL}`);
  }
  const buffer = Buffer.from(compact, 'base64');
  if (buffer.length <= 0) throw new BadRequestException('Файл пустой');
  if (buffer.length > MAX_ATTACHMENT_BYTES) {
    throw new PayloadTooLargeException(`Файл больше ${MAX_ATTACHMENT_SIZE_LABEL}`);
  }
  return buffer;
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** Заголовок Content-Disposition: inline только для растровых картинок и PDF. */
export function buildContentDisposition(
  name: string,
  kind: SessionAttachmentKind,
): string {
  const safeName = sanitizeAttachmentName(name);
  const inline = kind === 'image' || kind === 'pdf';
  const asciiFallback =
    safeName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file';
  return `${inline ? 'inline' : 'attachment'}; filename="${asciiFallback}"; filename*=UTF-8''${encodeRfc5987(safeName)}`;
}

/** Безопасный Content-Type для отдачи файла. */
export function resolveResponseContentType(meta: SessionAttachmentMeta): string {
  const mime = normalizeMime(meta.mime);
  if (!mime || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mime)) return 'application/octet-stream';
  return mime;
}
