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

function isLoopbackHttpPage(): boolean {
  try {
    const { protocol, hostname } = window.location;
    if (protocol !== 'http:' && protocol !== 'https:') return false;
    const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}

/**
 * UI открыт Tauri-окном с runtime-gateway (loopback HTTP, не Vite dev):
 * запросы идут через тот же origin, а gateway проксирует /api, /socket.io, /ws.
 * Классический `tauri dev` (Vite) и вшитый production-UI ходят в API напрямую.
 */
export function isDesktopRuntimeGateway(): boolean {
  if (!isDesktopRuntime() || !isLoopbackHttpPage()) return false;
  try {
    return !document.querySelector('script[src="/@vite/client"]');
  } catch {
    return false;
  }
}

/**
 * Базовый URL API без завершающего слэша.
 * Для web и desktop-runtime (через gateway) возвращает пустую строку — запросы идут
 * относительными путями через прокси того же origin.
 */
export function getApiBaseUrl(): string {
  if (!isDesktopRuntime()) return '';
  if (isDesktopRuntimeGateway()) return '';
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
