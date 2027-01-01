import { useSyncExternalStore } from 'react';

/**
 * Общие часы для относительных дат задач: один таймер на всех подписчиков
 * (обновление раз в секунду, только пока вкладка видима). Компоненты дат
 * подписываются через `useTaskClockNow`, поэтому тикают только они, а не всё дерево.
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

function subscribeTaskClock(listener: () => void): () => void {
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

function getTaskClockSnapshot(): number {
  return nowMs;
}

export function useTaskClockNow(): number {
  return useSyncExternalStore(subscribeTaskClock, getTaskClockSnapshot, getTaskClockSnapshot);
}
