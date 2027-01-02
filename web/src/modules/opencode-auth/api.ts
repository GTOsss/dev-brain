import { api } from '@/shared/api/client';
import type {
  OpenCodeAuthAttemptInfo,
  OpenCodeAuthAttemptState,
  OpenCodeAuthStatus,
} from './types';

const BASE = '/harness/opencode-auth';

export function getOpenCodeAuthStatus(): Promise<OpenCodeAuthStatus> {
  return api<OpenCodeAuthStatus>(`${BASE}/status`);
}

export function startOpenCodeAuth(): Promise<OpenCodeAuthAttemptInfo> {
  return api<OpenCodeAuthAttemptInfo>(`${BASE}/start`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function getOpenCodeAuthAttempt(
  attemptID: string,
): Promise<OpenCodeAuthAttemptState> {
  return api<OpenCodeAuthAttemptState>(
    `${BASE}/attempts/${encodeURIComponent(attemptID)}`,
  );
}

export function completeOpenCodeAuth(
  attemptID: string,
  code: string,
): Promise<OpenCodeAuthAttemptState> {
  return api<OpenCodeAuthAttemptState>(
    `${BASE}/attempts/${encodeURIComponent(attemptID)}/complete`,
    {
      method: 'POST',
      body: JSON.stringify({ code }),
    },
  );
}

export async function cancelOpenCodeAuth(attemptID: string): Promise<void> {
  await api<unknown>(`${BASE}/attempts/${encodeURIComponent(attemptID)}`, {
    method: 'DELETE',
  });
}

export function reopenOpenCodeAuthBrowser(
  attemptID: string,
): Promise<{ opened: boolean; url: string }> {
  return api<{ opened: boolean; url: string }>(
    `${BASE}/attempts/${encodeURIComponent(attemptID)}/open`,
    { method: 'POST', body: JSON.stringify({}) },
  );
}
