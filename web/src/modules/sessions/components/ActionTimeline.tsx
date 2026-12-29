import { CheckCircle2, ChevronRight, Circle, Loader2, Wrench, XCircle } from 'lucide-react';
import type { MessageAction } from '@/shared/types';
import { useActionFoldingStore } from '../actionFolding';

interface ActionTimelineProps {
  actions: MessageAction[];
  label?: string;
}

function formatValue(value: unknown) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function StatusIcon({ status }: { status: string }) {
  const normalized = status.toLowerCase();
  if (normalized === 'completed' || normalized === 'success') {
    return <CheckCircle2 size={14} className="shrink-0 text-emerald-400" />;
  }
  if (normalized === 'error' || normalized === 'failed') {
    return <XCircle size={14} className="shrink-0 text-red-400" />;
  }
  if (normalized === 'running' || normalized === 'pending') {
    return <Loader2 size={14} className="shrink-0 animate-spin text-blue-400" />;
  }
  return <Circle size={14} className="shrink-0 text-slate-500" />;
}

function ActionItem({ action }: { action: MessageAction }) {
  const open = useActionFoldingStore((state) => Boolean(state.expanded[action.id]));
  const setOpen = useActionFoldingStore((state) => state.setOpen);

  const duration =
    action.startedAt && action.finishedAt && action.finishedAt >= action.startedAt
      ? `${action.finishedAt - action.startedAt} мс`
      : null;
  const inputText = formatValue(action.input);
  const outputText = formatValue(action.output);
  const metaText = action.metadata ? formatValue(action.metadata) : '';

  return (
    <details
      open={open}
      data-harness-action={action.id}
      onToggle={(event) => {
        const nextOpen = event.currentTarget.open;
        if (nextOpen !== open) setOpen(action.id, nextOpen);
      }}
      className="group"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-1.5 text-xs text-slate-300 transition hover:bg-white/5">
        <ChevronRight
          size={13}
          className="shrink-0 text-slate-500 transition-transform group-open:rotate-90"
        />
        <StatusIcon status={action.status} />
        <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 font-mono text-[11px] text-slate-200">
          {action.tool}
        </span>
        <span className="min-w-0 flex-1 truncate">{action.title || action.status}</span>
        {duration && <span className="shrink-0 text-[10px] text-slate-500">{duration}</span>}
      </summary>
      <div className="space-y-2 border-t border-slate-700/50 bg-[#1e1f22] px-3 py-2 text-xs">
        {inputText && (
          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Вход
            </div>
            <pre className="max-h-52 overflow-auto whitespace-pre-wrap break-words rounded-md bg-black/30 p-2 font-mono text-[11px] text-slate-300">
              {inputText}
            </pre>
          </div>
        )}
        {outputText && (
          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Результат
            </div>
            <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-md bg-black/50 p-2 font-mono text-[11px] text-slate-200">
              {outputText}
            </pre>
          </div>
        )}
        {action.error && (
          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-red-400">
              Ошибка
            </div>
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border border-red-500/30 bg-red-950/30 p-2 font-mono text-[11px] text-red-300">
              {action.error}
            </pre>
          </div>
        )}
        {metaText && (
          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Метаданные
            </div>
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-black/30 p-2 font-mono text-[11px] text-slate-400">
              {metaText}
            </pre>
          </div>
        )}
      </div>
    </details>
  );
}

export function ActionTimeline({ actions, label = 'Действия OpenCode' }: ActionTimelineProps) {
  if (!actions.length) return null;

  return (
    <div className="overflow-hidden rounded-lg border border-slate-700/60 bg-[#25272b]">
      <div className="flex items-center gap-1.5 border-b border-slate-700/60 px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        <Wrench size={12} />
        {label} ({actions.length})
      </div>
      <div className="divide-y divide-slate-700/50">
        {actions.map((action, index) => (
          <ActionItem key={`${action.id}-${index}`} action={action} />
        ))}
      </div>
    </div>
  );
}
