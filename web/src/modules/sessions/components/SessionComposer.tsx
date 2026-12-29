import { FormEvent, useLayoutEffect, useRef, useState } from 'react';
import { Loader2, Send } from 'lucide-react';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { readSessionDraft, writeSessionDraft } from '../drafts';

interface SessionComposerProps {
  sessionId: string;
  onSend: (content: string) => Promise<void>;
  disabled?: boolean;
}

const MAX_TEXTAREA_HEIGHT = 200;

export function SessionComposer({ sessionId, onSend, disabled = false }: SessionComposerProps) {
  const [input, setInput] = useState(() => readSessionDraft(sessionId));
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fullWidth = useWorkspaceStore((s) => s.fullWidth);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    const nextHeight = Math.min(textarea.scrollHeight, MAX_TEXTAREA_HEIGHT);
    textarea.style.height = `${nextHeight}px`;
    textarea.style.overflowY = textarea.scrollHeight > MAX_TEXTAREA_HEIGHT ? 'auto' : 'hidden';
  }, [input]);

  const busy = disabled || sending;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || busy) return;
    setSendError(null);
    setSending(true);
    try {
      await onSend(trimmed);
      setInput('');
      writeSessionDraft(sessionId, '');
    } catch (error) {
      setSendError(error instanceof Error ? error.message : 'Не удалось отправить сообщение');
    } finally {
      setSending(false);
    }
  };

  const canSend = Boolean(input.trim()) && !busy;

  return (
    <form className="shrink-0 border-t border-black/40 bg-[#2b2d30] px-4 py-3" onSubmit={submit}>
      <div className={`mx-auto w-full ${fullWidth ? 'max-w-none' : 'max-w-3xl'}`}>
        {sendError && (
          <div className="mb-2 rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-1.5 text-xs text-red-300">
            {sendError}
          </div>
        )}
        <div className="flex items-end gap-3">
          <textarea
            ref={textareaRef}
            data-session-composer="true"
            value={input}
            onChange={(e) => {
              const value = e.target.value;
              setInput(value);
              writeSessionDraft(sessionId, value);
            }}
            placeholder="Сообщение для AI-сессии…"
            rows={2}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                document
                  .querySelector<HTMLElement>('[data-chat-scroll="true"]')
                  ?.focus({ preventScroll: true });
                return;
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void submit(e as unknown as FormEvent);
              }
            }}
            className="max-h-[200px] min-h-[56px] flex-1 resize-none overflow-y-hidden rounded-xl border border-slate-700 bg-[#1e1f22] px-3.5 py-2.5 text-sm leading-6 text-slate-200 outline-none transition placeholder:text-slate-500 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 disabled:cursor-default disabled:opacity-60"
            disabled={busy}
          />
          <button
            type="submit"
            disabled={!canSend}
            aria-label={busy ? 'Отправка…' : 'Отправить сообщение'}
            title={busy ? 'Идёт отправка или генерация ответа' : 'Отправить (Enter)'}
            className="mb-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-blue-600 text-white shadow-md shadow-blue-900/40 transition hover:bg-blue-500 active:scale-95 disabled:cursor-default disabled:bg-slate-600 disabled:shadow-none"
          >
            {busy ? <Loader2 size={17} className="animate-spin" /> : <Send size={17} />}
          </button>
        </div>
        <div className="mt-1.5 text-[11px] text-slate-500">
          Enter — отправить, Shift+Enter — новая строка, Esc — к чату (прокрутка PageUp/PageDown)
        </div>
      </div>
    </form>
  );
}
