import type { ReactNode } from 'react';
import { AlertTriangle, ChevronRight, ListTree, Loader2 } from 'lucide-react';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { useActionFoldingStore } from '../actionFolding';

interface HarnessDetailsAccordionProps {
  accordionKey: string;
  children: ReactNode;
  actionCount?: number;
  reasoningCount?: number;
  intermediateTextCount?: number;
  live?: boolean;
  liveStatus?: string | null;
  error?: string | null;
}

/**
 * Объединяющий аккордеон деталей работы harness (рассуждения, действия и
 * промежуточные текстовые сегменты сообщения assistant). По умолчанию свёрнут;
 * ручное раскрытие запоминается в памяти вкладки и переживает стриминг/новые
 * сообщения и переход live-сообщения в сохранённое.
 */
export function HarnessDetailsAccordion({
  accordionKey,
  children,
  actionCount = 0,
  reasoningCount = 0,
  intermediateTextCount = 0,
  live = false,
  liveStatus = null,
  error = null,
}: HarnessDetailsAccordionProps) {
  const storedOpen = useActionFoldingStore((state) => Boolean(state.accordions[accordionKey]));
  const setAccordionOpen = useActionFoldingStore((state) => state.setAccordionOpen);
  const alwaysOpen = useWorkspaceStore((state) => state.alwaysOpenActions);
  const open = alwaysOpen || storedOpen;

  const summaryParts: string[] = [];
  if (actionCount > 0) summaryParts.push(`Действия: ${actionCount}`);
  if (reasoningCount > 0) summaryParts.push(`Рассуждения: ${reasoningCount}`);
  if (intermediateTextCount > 0) summaryParts.push(`Текст: ${intermediateTextCount}`);

  return (
    <details
      open={open}
      data-harness-accordion="true"
      data-harness-accordion-key={accordionKey}
      data-harness-accordion-open={open ? 'true' : 'false'}
      onToggle={(event) => {
        if (alwaysOpen) {
          if (!event.currentTarget.open) event.currentTarget.open = true;
          return;
        }
        const nextOpen = event.currentTarget.open;
        if (nextOpen !== open) setAccordionOpen(accordionKey, nextOpen);
      }}
      className="group overflow-hidden rounded-lg border border-slate-700/60 bg-[#25272b]"
    >
      <summary
        className={`flex list-none items-center gap-2 px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400 transition ${
          alwaysOpen ? 'cursor-default' : 'cursor-pointer hover:bg-white/5'
        }`}
      >
        <ChevronRight
          size={13}
          className="shrink-0 text-slate-500 transition-transform group-open:rotate-90"
        />
        <ListTree size={13} className="shrink-0 text-slate-400" />
        <span className="shrink-0">Детали работы harness</span>
        {summaryParts.length > 0 && (
          <span className="min-w-0 flex-1 truncate normal-case tracking-normal text-[11px] font-normal text-slate-500">
            {summaryParts.join(' · ')}
          </span>
        )}
        {live && (
          <span className="ml-auto flex shrink-0 items-center gap-1.5 normal-case tracking-normal text-blue-400">
            <Loader2 size={12} className="animate-spin" />
            <span>{liveStatus || 'Выполняется…'}</span>
          </span>
        )}
        {error && (
          <span
            data-harness-accordion-error="true"
            className="ml-auto flex shrink-0 items-center gap-1 normal-case tracking-normal text-red-400"
            title={error}
          >
            <AlertTriangle size={12} />
            <span>Ошибка</span>
          </span>
        )}
      </summary>
      <div className="flex flex-col gap-3 border-t border-slate-700/50 bg-[#1e1f22]/60 px-2.5 py-2.5">
        {children}
      </div>
    </details>
  );
}
