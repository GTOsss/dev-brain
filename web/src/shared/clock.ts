import { useSyncExternalStore } from 'react';

/**
 * Общие секундные часы для таймеров интерфейса: один `setInterval` на всех
 * подписчиков (обновление раз в секунду, тик только пока вкладка видима).
 * Компоненты подписываются через `useSecondClockNow`, поэтому перерисовываются
 * только они, а не всё дерево.
 */
let nowMs = Date.now();
const listeners = new Set<() => void>();
let timerId: number | null = null;
let visibilityBound = false;

function emit() {
  nowMs = Date.now();
  for (const listener of listeners) listener();
}

function handleTick() {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  emit();
}

function handleVisibilityChange() {
  if (typeof document !== 'undefined' && document.visibilityState === 'visible') emit();
}

function start() {
  if (timerId === null) timerId = window.setInterval(handleTick, 1000);
  if (!visibilityBound && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
    visibilityBound = true;
  }
}

function stop() {
  if (timerId !== null) {
    window.clearInterval(timerId);
    timerId = null;
  }
  if (visibilityBound && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    visibilityBound = false;
  }
}

function subscribeSecondClock(listener: () => void): () => void {
  const wasEmpty = listeners.size === 0;
  listeners.add(listener);
  if (wasEmpty) {
    nowMs = Date.now();
    start();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stop();
  };
}

function getSecondClockSnapshot(): number {
  return nowMs;
}

export function useSecondClockNow(): number {
  return useSyncExternalStore(
    subscribeSecondClock,
    getSecondClockSnapshot,
    getSecondClockSnapshot,
  );
}
