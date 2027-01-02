export interface OpenCodeAuthAccount {
  label?: string;
  email?: string;
}

export interface OpenCodeAuthStatus {
  authorized: boolean;
  account?: OpenCodeAuthAccount;
}

export interface OpenCodeAuthAttemptInfo {
  attemptID: string;
  url: string;
  instructions: string;
  mode: 'auto' | 'code';
  paste?: boolean;
  notice?: string;
  time: {
    created: number;
    expires: number;
  };
  browserOpened: boolean;
}

export type OpenCodeAuthAttemptStateName = 'pending' | 'complete' | 'failed' | 'expired';

export interface OpenCodeAuthAttemptState {
  attemptID: string;
  status: OpenCodeAuthAttemptStateName;
  message?: string;
  time?: {
    created: number;
    expires: number;
  };
  authorized?: boolean;
  account?: OpenCodeAuthAccount;
}

/** Модель пресета использует облачный аккаунт OpenCode (opencode-go / opencode). */
export function presetRequiresOpenCodeAuth(model: string | null | undefined): boolean {
  const value = (model ?? '').trim();
  return value.startsWith('opencode-go/') || value.startsWith('opencode/');
}
