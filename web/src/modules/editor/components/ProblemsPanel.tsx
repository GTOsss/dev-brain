import { useMemo } from 'react';
import { AlertTriangle, Info, Lightbulb, AlertOctagon, X } from 'lucide-react';
import { useProblemsStore, diagnosticToProblem, type ProblemItem } from '../problems/store';

interface ProblemsPanelProps {
  projectPath: string | null;
  onReveal: (item: ProblemItem) => void;
  onClose: () => void;
}

const SEVERITY_ORDER = { error: 0, warning: 1, info: 2, hint: 3 } as const;

export function ProblemsPanel({ projectPath, onReveal, onClose }: ProblemsPanelProps) {
  const byUri = useProblemsStore((state) => state.byUri);
  const filters = useProblemsStore((state) => state.filters);
  const toggleFilter = useProblemsStore((state) => state.toggleFilter);

  const items = useMemo(() => {
    const result: ProblemItem[] = [];
    for (const [uri, diagnostics] of Object.entries(byUri)) {
      for (const diagnostic of diagnostics) {
        const item = diagnosticToProblem(uri, diagnostic, projectPath ?? undefined);
        if (!filters[item.severity]) continue;
        result.push(item);
      }
    }
    result.sort((a, b) => {
      const sev = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
      if (sev !== 0) return sev;
      const path = a.relativePath.localeCompare(b.relativePath);
      if (path !== 0) return path;
      if (a.line !== b.line) return a.line - b.line;
      return a.character - b.character;
    });
    return result;
  }, [byUri, filters, projectPath]);

  const counts = useMemo(() => {
    const result = { error: 0, warning: 0, info: 0, hint: 0 };
    for (const diagnostics of Object.values(byUri)) {
      for (const diagnostic of diagnostics) {
        const item = diagnosticToProblem('', diagnostic);
        result[item.severity] += 1;
      }
    }
    return result;
  }, [byUri]);

  return (
    <div className="flex h-52 shrink-0 flex-col border-t border-black/40 bg-[#1d1d26]">
      <div className="flex h-8 shrink-0 items-center gap-3 border-b border-black/30 bg-[#2c2c3b] px-3 text-[11px]">
        <span className="font-semibold uppercase tracking-wider text-slate-400">Проблемы</span>
        <div className="flex items-center gap-1.5">
          {(
            [
              ['error', 'Ошибки', AlertOctagon, 'text-red-400'],
              ['warning', 'Предупреждения', AlertTriangle, 'text-amber-400'],
              ['info', 'Информация', Info, 'text-sky-400'],
              ['hint', 'Подсказки', Lightbulb, 'text-slate-400'],
            ] as const
          ).map(([severity, label, Icon, color]) => (
            <button
              key={severity}
              type="button"
              title={`${label}: фильтр`}
              onClick={() => toggleFilter(severity)}
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition ${
                filters[severity]
                  ? 'bg-white/10 text-slate-200'
                  : 'text-slate-600 hover:bg-white/5 hover:text-slate-400'
              }`}
            >
              <Icon size={11} className={filters[severity] ? color : ''} />
              <span>{counts[severity]}</span>
            </button>
          ))}
        </div>
        <span className="ml-auto text-[10px] text-slate-500">Всего: {items.length}</span>
        <button
          type="button"
          title="Скрыть панель проблем"
          aria-label="Скрыть панель проблем"
          onClick={onClose}
          className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
        >
          <X size={13} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {items.length === 0 && (
          <div className="px-4 py-4 text-xs text-slate-500">
            Проблем не найдено. Диагностика появится после ответа языкового сервера.
          </div>
        )}
        {items.map((item, index) => {
          const Icon =
            item.severity === 'error'
              ? AlertOctagon
              : item.severity === 'warning'
                ? AlertTriangle
                : item.severity === 'info'
                  ? Info
                  : Lightbulb;
          const color =
            item.severity === 'error'
              ? 'text-red-400'
              : item.severity === 'warning'
                ? 'text-amber-400'
                : item.severity === 'info'
                  ? 'text-sky-400'
                  : 'text-slate-400';
          return (
            <button
              key={`${item.uri}:${item.line}:${item.character}:${index}`}
              type="button"
              onClick={() => onReveal(item)}
              className="flex w-full items-start gap-2 px-3 py-1.5 text-left transition hover:bg-white/5"
            >
              <Icon size={13} className={`mt-0.5 shrink-0 ${color}`} />
              <span className="min-w-0 flex-1">
                <span className="block break-words text-xs text-slate-200">{item.message}</span>
                <span className="mt-0.5 flex items-center gap-1.5 text-[10px] text-slate-500">
                  <span className="truncate">{item.relativePath}</span>
                  <span className="shrink-0">
                    [{item.line + 1}:{item.character + 1}]
                  </span>
                  {item.source && <span className="shrink-0">· {item.source}</span>}
                  {item.code !== null && item.code !== undefined && (
                    <span className="shrink-0">· {String(item.code)}</span>
                  )}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
