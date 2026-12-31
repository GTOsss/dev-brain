import { apiUrl } from './config';

const TOKEN_KEY = 'dev-brain-token';

export function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  readonly status: number;
  readonly data: any;
  /** Структурированные поля ошибок API (мерж worktree и др.). */
  readonly code: string | null;
  readonly details: any;
  readonly jobId: string | null;
  readonly stage: string | null;
  readonly recoverable: boolean | null;

  constructor(message: string, status: number, data: any) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
    const body = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    this.code = typeof body.code === 'string' ? body.code : null;
    this.details = body.details ?? null;
    this.jobId = typeof body.jobId === 'string' ? body.jobId : null;
    this.stage = typeof body.stage === 'string' ? body.stage : null;
    this.recoverable = typeof body.recoverable === 'boolean' ? body.recoverable : null;
  }
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const response = await fetch(apiUrl(`/api${path}`), {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers ?? {}),
    },
  });

  const text = await response.text();
  let data: any = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!response.ok) {
    const rawMessage =
      data && typeof data === 'object'
        ? Array.isArray(data.message)
          ? data.message.join(', ')
          : data.message
        : typeof data === 'string'
          ? data
          : null;
    throw new ApiError(rawMessage || `Ошибка запроса (${response.status})`, response.status, data);
  }

  return data as T;
}
