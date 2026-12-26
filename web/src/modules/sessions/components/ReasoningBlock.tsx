import { useEffect, useRef, useState } from 'react';
import { Brain, ChevronRight } from 'lucide-react';

interface ReasoningBlockProps {
  content: string;
  streaming?: boolean;
}

export function ReasoningBlock({ content, streaming = false }: ReasoningBlockProps) {
  const [open, setOpen] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!streaming) return;
    const body = bodyRef.current;
    if (body) body.scrollTop = body.scrollHeight;
  }, [content, streaming]);

  if (!content.trim()) return null;

  if (streaming) {
    return (
      <div className="overflow-hidden rounded-lg border border-violet-500/30 bg-violet-950/20">
        <div className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-violet-300">
          <Brain size={12} className="shrink-0" />
          <span>Рассуждения модели…</span>
        </div>
        <div
          ref={bodyRef}
          className="max-h-72 overflow-auto border-t border-violet-500/20 bg-black/20 px-3 py-2 text-sm leading-relaxed text-slate-300 whitespace-pre-wrap break-words"
        >
          {content}
        </div>
      </div>
    );
  }

  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="group overflow-hidden rounded-lg border border-violet-500/30 bg-violet-950/20"
    >
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-violet-300 transition hover:bg-violet-500/10">
        <ChevronRight
          size={13}
          className="shrink-0 text-violet-400 transition-transform group-open:rotate-90"
        />
        <Brain size={12} className="shrink-0" />
        <span>Рассуждения модели</span>
      </summary>
      <div className="max-h-72 overflow-auto border-t border-violet-500/20 bg-black/20 px-3 py-2 text-sm leading-relaxed text-slate-300 whitespace-pre-wrap break-words">
        {content}
      </div>
    </details>
  );
}
