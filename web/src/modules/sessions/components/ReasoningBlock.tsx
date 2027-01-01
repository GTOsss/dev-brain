import { useEffect, useRef, useState } from 'react';
import { Brain, ChevronRight } from 'lucide-react';
import { MarkdownContent } from '@/shared/ui/MarkdownContent';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { useActionFoldingStore } from '../actionFolding';

interface ReasoningBlockProps {
  content: string;
  streaming?: boolean;
  /** Стабильный ключ шага harness для навигации по шагам. */
  stepKey?: string;
  /** Текущий выбранный шаг harness. */
  selected?: boolean;
}

/**
 * Запоминаем раскрытые блоки рассуждений в памяти вкладки, чтобы они не
 * сворачивались при переходе харнесса к следующим операциям и при замене
 * live-сообщения финальным.
 */
const expandedReasoning = new Set<string>();

function reasoningKey(content: string): string {
  const normalized = content.trim();
  let hash = 5381;
  for (let i = 0; i < normalized.length; i += 1) {
    hash = ((hash << 5) + hash) ^ normalized.charCodeAt(i);
  }
  return `${normalized.length}:${(hash >>> 0).toString(36)}`;
}

export function ReasoningBlock({
  content,
  streaming = false,
  stepKey,
  selected = false,
}: ReasoningBlockProps) {
  const key = reasoningKey(content);
  const [open, setOpen] = useState(() => streaming || expandedReasoning.has(key));
  const bodyRef = useRef<HTMLDivElement>(null);
  const wasStreamingRef = useRef(streaming);
  const autoScroll = useWorkspaceStore((s) => s.autoScroll);
  const blockHeightUnlimited = useWorkspaceStore((s) => s.blockHeightUnlimited);
  const reasoningCommand = useActionFoldingStore((s) => s.reasoningCommand);
  const appliedReasoningCommandRef = useRef(reasoningCommand?.nonce ?? 0);

  // Раскрыть/свернуть все рассуждения (Ctrl+Shift+± / кнопки тулбара чата).
  useEffect(() => {
    if (!reasoningCommand || reasoningCommand.nonce === appliedReasoningCommandRef.current) return;
    appliedReasoningCommandRef.current = reasoningCommand.nonce;
    setOpen(reasoningCommand.open);
    if (reasoningCommand.open) {
      if (!streaming) expandedReasoning.add(reasoningKey(content));
    } else {
      expandedReasoning.delete(reasoningKey(content));
    }
  }, [reasoningCommand, content, streaming]);

  useEffect(() => {
    if (!streaming || !autoScroll || !open) return;
    const body = bodyRef.current;
    if (body) body.scrollTop = body.scrollHeight;
  }, [content, streaming, autoScroll, open]);

  useEffect(() => {
    if (wasStreamingRef.current && !streaming) {
      if (open) expandedReasoning.add(reasoningKey(content));
      else expandedReasoning.delete(reasoningKey(content));
    }
    wasStreamingRef.current = streaming;
  }, [streaming, open, content]);

  if (!content.trim()) return null;

  // Сервер вставляет '\n\n' как разделитель перед новыми частями рассуждений.
  // В UI убираем ведущие пустые строки, не меняя исходные данные.
  const displayContent = content.replace(/^(?:\r?\n)+/, '');

  const handleToggle = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!streaming) {
      if (nextOpen) expandedReasoning.add(reasoningKey(content));
      else expandedReasoning.delete(reasoningKey(content));
    }
  };

  return (
    <details
      open={open}
      data-harness-step="reasoning"
      data-harness-step-key={stepKey}
      data-harness-step-selected={selected ? 'true' : undefined}
      aria-current={selected ? 'step' : undefined}
      onToggle={(event) => handleToggle(event.currentTarget.open)}
      className={`group overflow-hidden rounded-lg border border-violet-500/30 bg-violet-950/20 ${
        selected ? 'harness-step-selected' : ''
      }`}
    >
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-violet-300 transition hover:bg-violet-500/10">
        <ChevronRight
          size={13}
          className="shrink-0 text-violet-400 transition-transform group-open:rotate-90"
        />
        <Brain size={12} className="shrink-0" />
        <span>{streaming ? 'Рассуждения модели…' : 'Рассуждения модели'}</span>
      </summary>
      <div
        ref={bodyRef}
        className={`border-t border-violet-500/20 bg-black/20 px-3 py-2 ${
          blockHeightUnlimited ? '' : 'max-h-72 overflow-auto'
        }`}
      >
        <MarkdownContent content={displayContent} className="text-slate-300" />
      </div>
    </details>
  );
}
