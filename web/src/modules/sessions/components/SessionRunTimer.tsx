import { Clock } from 'lucide-react';
import { useSecondClockNow } from '@/shared/clock';
import type { SessionRunTiming } from '@/shared/types';
import { buildRunTimerValues, formatRunDuration, type RunTimerValues } from '../runTimer';

interface SessionRunTimerProps {
  /** true — идёт активный прогон (`pending`), false — последний завершённый. */
  running: boolean;
  timing: SessionRunTiming | null;
}

function RunTimerView({
  running,
  timing,
  nowMs,
}: {
  running: boolean;
  timing: SessionRunTiming;
  nowMs: number;
}) {
  const values: RunTimerValues | null = buildRunTimerValues(timing, running, nowMs);
  if (!values) return null;
  const primaryMs = values.totalMs ?? values.workMs;
  if (primaryMs === null) return null;

  const formatOrDash = (value: number | null) =>
    value === null ? '—' : formatRunDuration(value);
  const lines = [
    running ? 'Выполнение harness' : 'Последний прогон harness',
    `С момента отправки сообщения: ${formatOrDash(values.totalMs)}`,
    `Задержка запуска harness: ${formatOrDash(values.delayMs)}`,
    `Время работы harness: ${formatOrDash(values.workMs)}`,
  ];
  const title = lines.join('\n');

  return (
    <span
      data-session-run-timer={running ? 'running' : 'done'}
      data-session-run-timer-total={
        values.totalMs !== null ? String(Math.round(values.totalMs)) : undefined
      }
      data-session-run-timer-delay={
        values.delayMs !== null ? String(Math.round(values.delayMs)) : undefined
      }
      data-session-run-timer-work={
        values.workMs !== null ? String(Math.round(values.workMs)) : undefined
      }
      title={title}
      aria-label={lines.join('. ')}
      className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-xs tabular-nums ${
        running
          ? 'border-sky-500/50 bg-sky-600/20 text-sky-200'
          : 'border-slate-700 bg-[#1e1f22] text-slate-400'
      }`}
    >
      <Clock size={12} className={running ? 'animate-pulse' : undefined} />
      <span className="whitespace-nowrap">{formatRunDuration(primaryMs)}</span>
    </span>
  );
}

function LiveRunTimer({ timing }: { timing: SessionRunTiming }) {
  const nowMs = useSecondClockNow();
  return <RunTimerView running timing={timing} nowMs={nowMs} />;
}

/**
 * Таймер прогона harness в тулбаре AI-сессии: во время прогона тикает от
 * отправки сообщения, после завершения показывает последний прогон сессии.
 * Детализация (с отправки, задержка старта, время работы) — в `title`/`aria-label`.
 */
export function SessionRunTimer({ running, timing }: SessionRunTimerProps) {
  if (!timing) return null;
  return running ? <LiveRunTimer timing={timing} /> : <RunTimerView running={false} timing={timing} nowMs={Date.now()} />;
}
