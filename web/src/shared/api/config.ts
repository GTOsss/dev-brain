import { isTauri } from '@tauri-apps/api/core';

/**
 * Бэкенд NestJS всегда работает отдельным процессом/сервером.
 * В web-режиме UI ходит на тот же origin (Vite proxy в dev, static-web в prod),
 * а в desktop-режиме Tauri — напрямую на API по явному адресу.
 */
export const DEFAULT_DESKTOP_API_URL = 'http://127.0.0.1:3001';

const configuredApiUrl = (import.meta.env.VITE_API_URL as string | undefined)?.trim() ?? '';

function normalizeBaseUrl(url: string): string {
  return url
    .replace(/\/+$/, '')
    .replace(/\/\/localhost(?=[:/]|$)/i, '//127.0.0.1');
}

export function isDesktopRuntime(): boolean {
  try {
    return isTauri();
  } catch {
    return false;
  }
}

/**
 * Базовый URL API без завершающего слэша.
 * Для web возвращает пустую строку — запросы идут относительными путями
 * через прокси того же origin.
 */
export function getApiBaseUrl(): string {
  if (!isDesktopRuntime()) return '';
  return normalizeBaseUrl(configuredApiUrl || DEFAULT_DESKTOP_API_URL);
}

/** URL REST-ресурса API: `/api/...` в web и `http://host/api/...` в desktop. */
export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const base = getApiBaseUrl();
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

/** Origin бэкенда (для Socket.IO и других подключений). */
export function getApiOrigin(): string {
  const base = getApiBaseUrl();
  if (base) {
    try {
      return new URL(base).origin;
    } catch {
      return base;
    }
  }
  return typeof window !== 'undefined' ? window.location.origin : '';
}

/** WebSocket-URL к бэкенду: тот же origin в web, прямой адрес API в desktop. */
export function apiWebSocketUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const base = getApiBaseUrl();
  if (base) {
    try {
      const url = new URL(base);
      const protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${protocol}//${url.host}${normalizedPath}`;
    } catch {
      // Некорректный VITE_API_URL — откатываемся на текущий origin.
    }
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}${normalizedPath}`;
}
