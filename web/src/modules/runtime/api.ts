import type {
  RuntimeApplyResponse,
  RuntimeLastApply,
  RuntimePhase,
  RuntimeRelease,
  RuntimeReleaseNote,
  RuntimeStatus,
} from './types';

const STATUS_URL = '/runtime/status';
const APPLY_URL = '/runtime/apply';
const RELEASES_URL = '/runtime/releases';
const STATUS_TIMEOUT_MS = 8000;
const APPLY_TIMEOUT_MS = 20000;

const RUNTIME_PHASES: readonly RuntimePhase[] = [
  'idle',
  'starting',
  'applying',
  'rolling_back',
  'failed',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRuntimePhase(value: unknown): value is RuntimePhase {
  return typeof value === 'string' && (RUNTIME_PHASES as readonly string[]).includes(value);
}

function parseString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function parseNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function parseOptionalNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function parseRelease(value: unknown): RuntimeRelease | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || !value.id.trim()) return null;
  const release: RuntimeRelease = {
    id: value.id,
    commit: parseString(value.commit),
    builtAt: parseString(value.builtAt),
    branch: parseString(value.branch),
  };
  const version = parseOptionalNonEmptyString(value.version);
  if (version !== undefined) release.version = version;
  const changelog = parseOptionalNonEmptyString(value.changelog);
  if (changelog !== undefined) release.changelog = changelog;
  return release;
}

function parseLastApply(value: unknown): RuntimeLastApply | null {
  if (!isRecord(value)) return null;
  if (typeof value.releaseId !== 'string' || typeof value.ok !== 'boolean') return null;
  return {
    releaseId: value.releaseId,
    ok: value.ok,
    rolledBackTo: parseNullableString(value.rolledBackTo),
    error: parseNullableString(value.error),
    startedAt: parseString(value.startedAt),
    finishedAt: parseString(value.finishedAt),
  };
}

/**
 * Строгая проверка формы `/runtime/status`: всё, что не является
 * JSON-объектом с признаком runtime=true и валидной структурой, считается
 * отсутствием runtime-режима (классический dev, production без супервизора,
 * SPA-fallback и т.п.).
 */
export function parseRuntimeStatus(raw: unknown): RuntimeStatus | null {
  if (!isRecord(raw)) return null;
  if (raw.runtime !== true) return null;
  if (!isRuntimePhase(raw.phase)) return null;
  if (!Array.isArray(raw.available)) return null;

  const available: RuntimeRelease[] = [];
  for (const item of raw.available) {
    const release = parseRelease(item);
    if (!release) return null;
    available.push(release);
  }

  let active: RuntimeRelease | null = null;
  if (raw.active !== null && raw.active !== undefined) {
    active = parseRelease(raw.active);
    if (!active) return null;
  }

  let target: RuntimeRelease | null = null;
  if (raw.target !== null && raw.target !== undefined) {
    target = parseRelease(raw.target);
    if (!target) return null;
  }

  return {
    runtime: true,
    phase: raw.phase,
    active,
    available,
    error: parseNullableString(raw.error),
    lastApply: parseLastApply(raw.lastApply),
    reloadRequired: raw.reloadRequired === true,
    target,
    updatedAt: parseString(raw.updatedAt),
  };
}

async function fetchWithTimeout(
  input: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readJsonBody(response: Response): Promise<unknown> {
  try {
    const text = await response.text();
    if (!text) return null;
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * GET `/runtime/status` строго same-origin и без Authorization-заголовка.
 * Любая ошибка (403/404, HTML, невалидный JSON, сеть) → null без исключения:
 * для UI это штатное отсутствие runtime-режима.
 */
export async function requestRuntimeStatus(): Promise<RuntimeStatus | null> {
  try {
    const response = await fetchWithTimeout(
      STATUS_URL,
      {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      },
      STATUS_TIMEOUT_MS,
    );
    if (response.status !== 200) return null;
    return parseRuntimeStatus(await readJsonBody(response));
  } catch {
    return null;
  }
}

function parseReleaseNote(value: unknown): RuntimeReleaseNote | null {
  if (!isRecord(value)) return null;
  if (typeof value.version !== 'string' || !value.version.trim()) return null;
  if (typeof value.markdown !== 'string') return null;
  const note: RuntimeReleaseNote = {
    version: value.version.trim(),
    date: parseString(value.date),
    markdown: value.markdown,
  };
  const tag = parseOptionalNonEmptyString(value.tag);
  if (tag !== undefined) note.tag = tag;
  const repositoryUrl = parseOptionalNonEmptyString(value.repositoryUrl);
  if (repositoryUrl !== undefined) note.repositoryUrl = repositoryUrl;
  return note;
}

/**
 * GET `/runtime/releases` — история релизов из release-notes/*.md (тот же
 * same-origin gateway и loopback-ограничение). При любой ошибке → null.
 */
export async function requestRuntimeReleases(): Promise<RuntimeReleaseNote[] | null> {
  try {
    const response = await fetchWithTimeout(
      RELEASES_URL,
      {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      },
      STATUS_TIMEOUT_MS,
    );
    if (response.status !== 200) return null;
    const raw = await readJsonBody(response);
    if (!isRecord(raw) || raw.runtime !== true || !Array.isArray(raw.releases)) return null;
    const releases: RuntimeReleaseNote[] = [];
    for (const item of raw.releases) {
      const note = parseReleaseNote(item);
      if (!note) return null;
      releases.push(note);
    }
    return releases;
  } catch {
    return null;
  }
}

export type RuntimeApplyResult =
  | { kind: 'accepted'; status: RuntimeStatus | null }
  | { kind: 'inProgress'; status: RuntimeStatus | null }
  | { kind: 'alreadyActive'; status: RuntimeStatus | null }
  | { kind: 'error'; message: string };

/**
 * POST `/runtime/apply { releaseId }` строго same-origin и без Authorization:
 * control API обслуживает loopback-эндпоинт runtime-gateway.
 */
export async function requestRuntimeApply(releaseId: string): Promise<RuntimeApplyResult> {
  let response: Response;
  try {
    response = await fetchWithTimeout(
      APPLY_URL,
      {
        method: 'POST',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ releaseId }),
      },
      APPLY_TIMEOUT_MS,
    );
  } catch (error) {
    const reason =
      error instanceof Error && error.name === 'AbortError'
        ? 'runtime-супервизор не ответил вовремя'
        : 'не удалось связаться с runtime-супервизором';
    return { kind: 'error', message: `Не удалось обновить версию: ${reason}` };
  }

  const raw = await readJsonBody(response);
  const body = isRecord(raw) ? (raw as Partial<RuntimeApplyResponse> & { error?: unknown }) : null;
  const status = body && 'status' in body ? parseRuntimeStatus(body.status) : null;
  const serverError =
    body && typeof body.error === 'string' && body.error.trim() ? body.error.trim() : null;

  if (response.status === 202 && body) {
    if (body.accepted === true) return { kind: 'accepted', status };
    if (body.accepted === false && body.inProgress === true) {
      return { kind: 'inProgress', status };
    }
  }
  if (response.status === 200 && body && body.accepted === false && body.alreadyActive === true) {
    return { kind: 'alreadyActive', status };
  }

  if (response.status === 403) {
    return {
      kind: 'error',
      message:
        serverError ??
        'Не удалось обновить версию: управление обновлением доступно только с loopback.',
    };
  }
  if (response.status === 404) {
    return {
      kind: 'error',
      message: serverError ?? 'Не удалось обновить версию: релиз не найден или runtime недоступен.',
    };
  }
  if (response.status === 400) {
    return {
      kind: 'error',
      message: serverError ?? 'Не удалось обновить версию: некорректный запрос.',
    };
  }
  if (!body) {
    return {
      kind: 'error',
      message: `Не удалось обновить версию: runtime вернул некорректный ответ (HTTP ${response.status}).`,
    };
  }
  return {
    kind: 'error',
    message: serverError ?? `Не удалось обновить версию (HTTP ${response.status}).`,
  };
}
