import type { Message, SessionRunTiming } from '@/shared/types';

export interface RunTimerValues {
  /** Прошло с момента отправки сообщения пользователем. */
  totalMs: number | null;
  /** Задержка запуска harness: startedAt - sentAt (или текущее ожидание до старта). */
  delayMs: number | null;
  /** Время работы harness: finishedAt - startedAt (или текущее время во время прогона). */
  workMs: number | null;
}

function validTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** Человекочитаемая длительность: часы/минуты/секунды, без отрицательных значений и NaN. */
export function formatRunDuration(ms: number): string {
  const safe = typeof ms === 'number' && Number.isFinite(ms) ? Math.max(0, ms) : 0;
  const totalSeconds = Math.floor(safe / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours} ч`);
  if (hours > 0 || minutes > 0) parts.push(`${minutes} мин`);
  parts.push(`${seconds} с`);
  return parts.join(' ');
}

export function buildRunTimerValues(
  timing: SessionRunTiming | null,
  running: boolean,
  nowMs: number,
): RunTimerValues | null {
  if (!timing) return null;
  const sentAt = validTimestamp(timing.sentAt);
  const startedAt = validTimestamp(timing.startedAt);
  const finishedAt = validTimestamp(timing.finishedAt);
  if (sentAt === null && startedAt === null) return null;

  const endAt = running ? nowMs : finishedAt;
  const totalMs =
    sentAt !== null && endAt !== null ? Math.max(0, endAt - sentAt) : null;

  let delayMs: number | null = null;
  if (sentAt !== null) {
    if (startedAt !== null) {
      delayMs = Math.max(0, startedAt - sentAt);
    } else if (running) {
      delayMs = Math.max(0, nowMs - sentAt);
    }
  }

  let workMs: number | null = null;
  if (startedAt !== null && endAt !== null) {
    workMs = Math.max(0, endAt - startedAt);
  } else if (running && sentAt !== null && startedAt === null) {
    workMs = 0;
  }

  if (totalMs === null && workMs === null) return null;
  return { totalMs, delayMs, workMs };
}

/** Последний завершённый прогон сессии — по метаданным итогового сообщения ассистента. */
export function findLastRunTiming(messages: Message[]): SessionRunTiming | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const timing = messages[i]?.meta?.runTiming;
    if (timing && typeof timing === 'object') return timing;
  }
  return null;
}
