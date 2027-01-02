import { create } from 'zustand';
import { requestRuntimeApply, requestRuntimeStatus, requestRuntimeUpdaterCheck } from './api';
import type { RuntimeRelease, RuntimeStatus } from './types';

export const RUNTIME_PENDING_RELEASE_KEY = 'dev-brain:runtime-pending-release';

const POLL_IDLE_MS = 5000;
const POLL_APPLY_MS = 1000;

export type RuntimeOverlayPhase = 'applying' | 'rolling_back';

export interface RuntimeState {
  enabled: boolean;
  status: RuntimeStatus | null;
  actionPending: boolean;
  pendingReleaseId: string | null;
  pendingRelease: RuntimeRelease | null;
  actionError: string | null;
  dismissedError: string | null;
  confirmRelease: RuntimeRelease | null;
  start: () => () => void;
  refresh: () => Promise<void>;
  checkForUpdates: () => Promise<{ ok: boolean; error?: string }>;
  requestUpdate: (release: RuntimeRelease | string) => void;
  cancelUpdate: () => void;
  confirmUpdate: () => void;
  applyRelease: (releaseId: string) => Promise<void>;
  dismissError: () => void;
}

function findReleaseInStatus(
  status: RuntimeStatus | null,
  releaseId: string,
): RuntimeRelease | null {
  if (!status) return null;
  if (status.active?.id === releaseId) return status.active;
  if (status.target?.id === releaseId) return status.target;
  return status.available.find((release) => release.id === releaseId) ?? null;
}

export function isRuntimeApplyInProgress(
  state: Pick<RuntimeState, 'status' | 'actionPending' | 'pendingReleaseId'>,
): boolean {
  const phase = state.status?.phase;
  if (phase === 'applying' || phase === 'rolling_back') return true;
  return state.actionPending || state.pendingReleaseId !== null;
}

export function getRuntimeOverlayPhase(
  state: Pick<RuntimeState, 'status' | 'actionPending' | 'pendingReleaseId'>,
): RuntimeOverlayPhase | null {
  if (state.status?.phase === 'rolling_back') return 'rolling_back';
  if (
    state.status?.phase === 'applying' ||
    state.actionPending ||
    state.pendingReleaseId !== null
  ) {
    return 'applying';
  }
  return null;
}

export function getRuntimeStatusError(status: RuntimeStatus | null): string | null {
  if (!status) return null;
  if (status.lastApply && status.lastApply.ok === false) {
    return (
      status.lastApply.error ||
      status.error ||
      `Не удалось применить релиз ${status.lastApply.releaseId}`
    );
  }
  if (status.phase === 'failed' && status.error) return status.error;
  return null;
}

export function getVisibleRuntimeError(
  state: Pick<RuntimeState, 'enabled' | 'status' | 'actionError' | 'dismissedError'>,
): string | null {
  const statusError = state.enabled ? getRuntimeStatusError(state.status) : null;
  const message = state.actionError ?? statusError;
  if (!message) return null;
  if (state.dismissedError === message) return null;
  return message;
}

// ---------------------------------------------------------------------------
// pending release в sessionStorage (страховка от повторного reload)
// ---------------------------------------------------------------------------

let memoryPendingReleaseId: string | null = null;

function readPendingReleaseId(): string | null {
  try {
    const stored = window.sessionStorage.getItem(RUNTIME_PENDING_RELEASE_KEY);
    if (stored && stored.trim()) return stored.trim();
  } catch {
    // sessionStorage недоступен — используем память вкладки
  }
  return memoryPendingReleaseId;
}

function writePendingReleaseId(releaseId: string): void {
  memoryPendingReleaseId = releaseId;
  try {
    window.sessionStorage.setItem(RUNTIME_PENDING_RELEASE_KEY, releaseId);
  } catch {
    // sessionStorage недоступен — остаётся memory fallback
  }
}

function clearPendingReleaseId(): void {
  memoryPendingReleaseId = null;
  try {
    window.sessionStorage.removeItem(RUNTIME_PENDING_RELEASE_KEY);
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// Опрос статуса: один экземпляр на приложение, без наложенных запросов
// ---------------------------------------------------------------------------

let subscribers = 0;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let inFlightStatus: Promise<void> | null = null;
let firstStatusHandled = false;
let reloadTriggered = false;

function clearPollTimer(): void {
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function scheduleNextPoll(): void {
  clearPollTimer();
  if (subscribers <= 0) return;
  const state = useRuntimeStore.getState();
  if (!state.enabled && !isRuntimeApplyInProgress(state)) return;
  const delay = isRuntimeApplyInProgress(state) ? POLL_APPLY_MS : POLL_IDLE_MS;
  pollTimer = setTimeout(() => {
    pollTimer = null;
    void refreshRuntimeStatus();
  }, delay);
}

function triggerReloadOnce(): void {
  if (reloadTriggered) return;
  reloadTriggered = true;
  try {
    window.location.reload();
  } catch {
    // ignore
  }
}

function applyStatus(status: RuntimeStatus, initial: boolean): void {
  const state = useRuntimeStore.getState();
  const activePhase = status.phase === 'applying' || status.phase === 'rolling_back';

  if (activePhase) {
    const targetId = status.target?.id ?? readPendingReleaseId();
    if (targetId && readPendingReleaseId() !== targetId) {
      writePendingReleaseId(targetId);
    }
    const pendingRelease =
      status.target ??
      (targetId ? findReleaseInStatus(status, targetId) : null) ??
      (targetId ? state.pendingRelease : null);
    useRuntimeStore.setState({
      enabled: true,
      status,
      pendingReleaseId: targetId,
      pendingRelease,
    });
    return;
  }

  if (initial) {
    // Первый валидный статус после загрузки страницы: если apply уже завершён
    // (успешно или с ошибкой), страница уже загружена в нужном состоянии —
    // просто очищаем pending, не перезагружая страницу.
    if (readPendingReleaseId()) clearPendingReleaseId();
    useRuntimeStore.setState({
      enabled: true,
      status,
      pendingReleaseId: null,
      pendingRelease: null,
    });
    return;
  }

  if (state.actionPending) {
    // POST /runtime/apply ещё в полёте — локальное ожидание не трогаем.
    useRuntimeStore.setState({ enabled: true, status });
    return;
  }

  const pending = readPendingReleaseId();
  const lastApplyOk = status.lastApply?.ok === true;

  if (pending) {
    if (status.phase === 'idle' && lastApplyOk && status.active?.id === pending) {
      clearPendingReleaseId();
      useRuntimeStore.setState({
        enabled: true,
        status,
        pendingReleaseId: null,
        pendingRelease: null,
      });
      triggerReloadOnce();
      return;
    }

    if (
      status.phase === 'failed' ||
      (status.lastApply && status.lastApply.ok === false && status.lastApply.releaseId === pending)
    ) {
      clearPendingReleaseId();
      useRuntimeStore.setState({
        enabled: true,
        status,
        pendingReleaseId: null,
        pendingRelease: null,
      });
      return;
    }

    if (status.phase === 'idle') {
      // Успех другого релиза или устаревший pending — reload не нужен.
      clearPendingReleaseId();
      useRuntimeStore.setState({
        enabled: true,
        status,
        pendingReleaseId: null,
        pendingRelease: null,
      });
      return;
    }

    useRuntimeStore.setState({ enabled: true, status });
    return;
  }

  if (status.phase === 'idle' || status.phase === 'failed') {
    useRuntimeStore.setState({
      enabled: true,
      status,
      pendingReleaseId: null,
      pendingRelease: null,
    });
    return;
  }

  useRuntimeStore.setState({ enabled: true, status });
}

async function runStatusRefresh(): Promise<void> {
  const status = await requestRuntimeStatus();
  if (status) {
    const initial = !firstStatusHandled;
    if (initial) firstStatusHandled = true;
    applyStatus(status, initial);
  } else {
    const current = useRuntimeStore.getState();
    if (current.enabled && !isRuntimeApplyInProgress(current)) {
      // Runtime перестал отвечать как runtime (например, gateway остановлен):
      // тихо выключаем элементы обновления и частый опрос.
      useRuntimeStore.setState({ enabled: false, status: null, confirmRelease: null });
    }
  }
  scheduleNextPoll();
}

function refreshRuntimeStatus(): Promise<void> {
  clearPollTimer();
  if (inFlightStatus) return inFlightStatus;
  const task = runStatusRefresh().finally(() => {
    if (inFlightStatus === task) inFlightStatus = null;
  });
  inFlightStatus = task;
  return task;
}

function handleWindowFocus(): void {
  if (subscribers > 0) void refreshRuntimeStatus();
}

function handleVisibilityChange(): void {
  if (subscribers > 0 && document.visibilityState === 'visible') {
    void refreshRuntimeStatus();
  }
}

function attachLifecycleListeners(): void {
  window.addEventListener('focus', handleWindowFocus);
  document.addEventListener('visibilitychange', handleVisibilityChange);
}

function detachLifecycleListeners(): void {
  window.removeEventListener('focus', handleWindowFocus);
  document.removeEventListener('visibilitychange', handleVisibilityChange);
}

export const useRuntimeStore = create<RuntimeState>((set, get) => ({
  enabled: false,
  status: null,
  actionPending: false,
  pendingReleaseId: null,
  pendingRelease: null,
  actionError: null,
  dismissedError: null,
  confirmRelease: null,

  start: () => {
    subscribers += 1;
    if (subscribers === 1) {
      attachLifecycleListeners();
      void refreshRuntimeStatus();
    }
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      subscribers = Math.max(0, subscribers - 1);
      if (subscribers === 0) {
        clearPollTimer();
        detachLifecycleListeners();
      }
    };
  },

  refresh: () => refreshRuntimeStatus(),

  checkForUpdates: async () => {
    const result = await requestRuntimeUpdaterCheck();
    if (result.status) {
      applyStatus(result.status, false);
    }
    if (result.kind === 'error') {
      set({ actionError: result.message, dismissedError: null });
      scheduleNextPoll();
      return { ok: false, error: result.message };
    }
    if (result.kind === 'notConfigured') {
      await refreshRuntimeStatus();
      return { ok: true };
    }
    // Внешняя проверка запущена (или уже идёт) — ждём её завершения по статусу.
    const startedAt = Date.now();
    for (let attempt = 0; attempt < 120; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const status = await requestRuntimeStatus();
      if (status) {
        applyStatus(status, false);
        if (!status.updater?.checking) {
          if (status.updater?.lastError) {
            const message = `Не удалось проверить обновления: ${status.updater.lastError}`;
            set({ actionError: message, dismissedError: null });
            return { ok: false, error: message };
          }
          return { ok: true };
        }
      }
      if (Date.now() - startedAt > 60000) {
        const message = 'Не удалось проверить обновления: проверка не завершилась вовремя';
        set({ actionError: message, dismissedError: null });
        return { ok: false, error: message };
      }
    }
    const message = 'Не удалось проверить обновления: проверка не завершилась вовремя';
    set({ actionError: message, dismissedError: null });
    return { ok: false, error: message };
  },

  requestUpdate: (releaseOrId) => {
    const state = get();
    if (isRuntimeApplyInProgress(state)) return;
    const release =
      typeof releaseOrId === 'string'
        ? findReleaseInStatus(state.status, releaseOrId)
        : releaseOrId;
    if (!release) return;
    set({ confirmRelease: release });
  },

  cancelUpdate: () => {
    set({ confirmRelease: null });
  },

  confirmUpdate: () => {
    const { confirmRelease } = get();
    if (!confirmRelease) return;
    set({ confirmRelease: null });
    void get().applyRelease(confirmRelease.id);
  },

  applyRelease: async (releaseId) => {
    const current = get();
    if (current.actionPending || isRuntimeApplyInProgress(current)) return;

    const release = findReleaseInStatus(current.status, releaseId) ?? {
      id: releaseId,
      commit: '',
      builtAt: '',
      branch: '',
    };

    set({
      actionPending: true,
      pendingReleaseId: releaseId,
      pendingRelease: release,
      actionError: null,
      dismissedError: null,
      confirmRelease: null,
    });
    writePendingReleaseId(releaseId);
    scheduleNextPoll();

    const result = await requestRuntimeApply(releaseId);

    if (result.kind === 'error') {
      if (readPendingReleaseId() === releaseId) clearPendingReleaseId();
      set({
        actionPending: false,
        pendingReleaseId: null,
        pendingRelease: null,
        actionError: result.message,
      });
      scheduleNextPoll();
      return;
    }

    if (result.kind === 'alreadyActive') {
      if (readPendingReleaseId() === releaseId) clearPendingReleaseId();
      set({
        actionPending: false,
        pendingReleaseId: null,
        pendingRelease: null,
        ...(result.status ? { enabled: true, status: result.status } : {}),
      });
      scheduleNextPoll();
      return;
    }

    const { status } = result;
    const targetId = status?.target?.id ?? releaseId;
    const targetRelease =
      status?.target ?? findReleaseInStatus(status, targetId) ?? release;
    writePendingReleaseId(targetId);
    set({
      actionPending: false,
      pendingReleaseId: targetId,
      pendingRelease: targetRelease,
      ...(status ? { enabled: true, status } : {}),
    });
    if (status) applyStatus(status, false);
    scheduleNextPoll();
  },

  dismissError: () => {
    const state = get();
    const statusError = state.enabled ? getRuntimeStatusError(state.status) : null;
    set({
      actionError: null,
      dismissedError: statusError ?? state.actionError,
    });
  },
}));
