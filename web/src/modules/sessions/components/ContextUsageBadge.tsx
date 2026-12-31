import { Gauge } from 'lucide-react';
import type { OpencodeContextUsage } from '@/shared/types';

function formatCompactTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1_000_000) {
    const millions = value / 1_000_000;
    return `${millions >= 10 ? Math.round(millions) : Number(millions.toFixed(1))}M`;
  }
  if (value >= 1000) {
    const thousands = value / 1000;
    return `${thousands >= 100 ? Math.round(thousands) : Number(thousands.toFixed(1))}K`;
  }
  return String(Math.round(value));
}

function formatPercent(value: number): string {
  return value.toFixed(1).replace(/\.0$/, '');
}

function formatExactTokens(value: number): string {
  return Math.round(value).toLocaleString('ru-RU');
}

export function ContextUsageBadge({ usage }: { usage?: OpencodeContextUsage | null }) {
  if (!usage) {
    return (
      <div
        title="Данные о контексте появятся после первого шага OpenCode"
        aria-label="Данные о контексте появятся после первого шага OpenCode"
        className="mb-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-700 bg-[#1e1f22] text-slate-500"
      >
        <Gauge size={15} className="shrink-0" />
      </div>
    );
  }

  const hasWindow = usage.contextWindow > 0;
  const percent =
    usage.percent ??
    (hasWindow
      ? Math.min(100, Math.round((usage.usedTokens / usage.contextWindow) * 1000) / 10)
      : null);
  const tone =
    percent === null
      ? 'border-slate-700 bg-[#1e1f22] text-slate-300'
      : percent >= 90
        ? 'border-red-500/50 bg-red-950/40 text-red-200'
        : percent >= 75
          ? 'border-amber-500/50 bg-amber-950/30 text-amber-200'
          : percent >= 50
            ? 'border-blue-500/50 bg-blue-600/20 text-blue-200'
            : 'border-emerald-500/40 bg-emerald-950/20 text-emerald-200';

  const titleLines = [
    `Занято в контексте: ${formatExactTokens(usage.usedTokens)} токенов`,
    hasWindow
      ? `Размер контекстного окна: ${formatExactTokens(usage.contextWindow)} токенов`
      : 'Размер контекстного окна: неизвестен',
    percent !== null ? `Использовано: ${formatPercent(percent)}%` : null,
    usage.model ? `Модель: ${usage.model}` : null,
  ].filter(Boolean);

  return (
    <div
      title={titleLines.join('\n')}
      aria-label={titleLines.join('; ')}
      className={`mb-0.5 flex h-10 shrink-0 items-center gap-1.5 rounded-xl border px-2 text-xs ${tone}`}
    >
      <Gauge size={15} className="shrink-0" />
      <span className="whitespace-nowrap">
        {percent !== null ? `${formatPercent(percent)}%` : null}
        {percent !== null ? ' · ' : null}
        {formatCompactTokens(usage.usedTokens)}
        {hasWindow ? ` / ${formatCompactTokens(usage.contextWindow)}` : ''}
      </span>
      {hasWindow && (
        <span className="relative h-1.5 w-8 overflow-hidden rounded-full bg-slate-700/80">
          <span
            className={`absolute inset-y-0 left-0 rounded-full ${
              percent !== null && percent >= 90
                ? 'bg-red-400'
                : percent !== null && percent >= 75
                  ? 'bg-amber-400'
                  : percent !== null && percent >= 50
                    ? 'bg-blue-400'
                    : 'bg-emerald-400'
            }`}
            style={{ width: `${Math.min(100, Math.max(0, percent ?? 0))}%` }}
          />
        </span>
      )}
    </div>
  );
}
