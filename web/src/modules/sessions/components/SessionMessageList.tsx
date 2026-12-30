import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { FileCode2, Loader2 } from 'lucide-react';
import type {
  Message,
  MessageAction,
  MessageFormAnswers,
  MessageTimelineSegment,
} from '@/shared/types';
import { MarkdownContent } from '@/shared/ui/MarkdownContent';
import { getFoldAllShortcut } from '@/shared/ui/shortcuts';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { setAllHarnessActionsOpen } from '../actionFolding';
import { ActionTimeline } from './ActionTimeline';
import { ReasoningBlock } from './ReasoningBlock';
import { SpecTokenText } from './SpecChips';

interface SessionMessageListProps {
  sessionId: string | null;
  messages: Message[];
  streaming: string;
  reasoningStreaming: string;
  liveStatus: string | null;
  pending: boolean;
  liveActions: MessageAction[];
  liveTimeline: MessageTimelineSegment[];
  error: string | null;
  projectPath?: string | null;
  rawTools?: boolean;
}

function ChangedFiles({ files, inline = false }: { files: string[]; inline?: boolean }) {
  return (
    <div className={inline ? '' : 'mt-3 border-t border-slate-700/60 pt-2.5'}>
      <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
        Созданные и изменённые файлы ({files.length})
      </div>
      <div className="flex flex-col gap-1">
        {files.map((file) => (
          <div
            key={file}
            className="flex items-center gap-2 rounded-lg border border-slate-700/50 bg-[#1e1f22] px-2 py-1.5 text-xs text-slate-300"
          >
            <FileCode2 size={14} className="shrink-0 text-blue-400" />
            <span className="min-w-0 flex-1 truncate font-mono text-[11px]" title={file}>
              {file}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function FinalAnswer({ content }: { content: string }) {
  return (
    <div className="rounded-lg border border-emerald-600/50 border-l-2 border-l-emerald-400/80 bg-emerald-500/[0.03] px-3.5 py-2.5">
      <MarkdownContent content={content} />
    </div>
  );
}

function TimelineContent({
  segments,
  actions,
  streamingReasoning = false,
  projectPath,
  rawTools = false,
  sessionId,
  messageId,
  files = [],
}: {
  segments: MessageTimelineSegment[];
  actions: MessageAction[];
  streamingReasoning?: boolean;
  projectPath?: string | null;
  rawTools?: boolean;
  sessionId?: string | null;
  messageId?: string | null;
  files?: string[];
}) {
  const actionsById = new Map(actions.map((action) => [action.id, action]));
  const nodes: ReactNode[] = [];
  let pendingActions: MessageAction[] = [];

  // Последний непустой текстовый сегмент — окончательный ответ LLM:
  // выделяем его и показываем изменённые файлы прямо перед ним.
  let finalTextIndex = -1;
  segments.forEach((segment, index) => {
    if (segment.type === 'text' && segment.content.trim()) finalTextIndex = index;
  });
  let filesRendered = false;

  const flushActions = (key: number) => {
    if (pendingActions.length === 0) return;
    nodes.push(
      <ActionTimeline
        key={`actions-${key}`}
        actions={pendingActions}
        projectPath={projectPath}
        rawMode={rawTools}
        sessionId={sessionId}
        messageId={messageId}
      />,
    );
    pendingActions = [];
  };

  segments.forEach((segment, index) => {
    if (segment.type === 'action') {
      const action = actionsById.get(segment.actionId);
      if (action) pendingActions.push(action);
      return;
    }

    flushActions(index);

    if (segment.type === 'reasoning') {
      if (!segment.content.trim()) return;
      const isActive = streamingReasoning && index === segments.length - 1;
      nodes.push(
        <ReasoningBlock key={`reasoning-${index}`} content={segment.content} streaming={isActive} />,
      );
    } else {
      if (!segment.content.trim()) return;
      if (index === finalTextIndex) {
        if (files.length > 0) {
          nodes.push(<ChangedFiles key="files" files={files} inline />);
          filesRendered = true;
        }
        nodes.push(<FinalAnswer key={`text-${index}`} content={segment.content} />);
      } else {
        nodes.push(<MarkdownContent key={`text-${index}`} content={segment.content} />);
      }
    }
  });

  flushActions(segments.length);
  if (files.length > 0 && !filesRendered) {
    nodes.push(<ChangedFiles key="files" files={files} inline />);
  }
  if (nodes.length === 0) return null;
  return <div className="flex flex-col gap-3">{nodes}</div>;
}

function FormAnswersContent({ answers }: { answers: MessageFormAnswers }) {
  return (
    <div className="max-w-[85%] self-end rounded-xl rounded-br-md border border-blue-500/30 bg-blue-600/20 px-4 py-2.5 text-slate-100">
      <div className="mb-2 flex flex-wrap items-baseline gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-blue-300">
        <span>Вы</span>
        {answers.title && (
          <span className="font-normal normal-case tracking-normal text-blue-200/70">
            · {answers.title}
          </span>
        )}
      </div>
      <div className="flex flex-col gap-2">
        {answers.items.map((item, index) => (
          <div
            key={`${item.key}-${index}`}
            className="rounded-lg border border-blue-400/20 bg-blue-950/30 px-3 py-2"
          >
            <div className="text-xs font-medium text-blue-100">{item.title || item.key}</div>
            {item.description && (
              <div className="mt-0.5 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-blue-200/70">
                {item.description}
              </div>
            )}
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {item.values.length > 0 ? (
                item.values.map((value, valueIndex) => (
                  <span
                    key={`${valueIndex}-${String(value.value)}`}
                    title={value.description}
                    className="inline-flex max-w-full items-center rounded-md border border-blue-400/30 bg-blue-500/25 px-2 py-0.5 text-xs text-blue-50"
                  >
                    <span className="break-words">{value.label}</span>
                  </span>
                ))
              ) : (
                <span className="text-[11px] italic text-blue-200/60">Без ответа</span>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function MessageBubble({
  message,
  sessionId,
  projectPath,
  rawTools,
}: {
  message: Message;
  sessionId?: string | null;
  projectPath?: string | null;
  rawTools?: boolean;
}) {
  const role = String(message.role).toLowerCase();
  const isUser = role === 'user';
  const reasoning = message.meta?.reasoning ?? '';
  const timeline = message.meta?.timeline ?? [];
  const generatedFiles = message.meta?.files ?? [];
  const actions = message.actions ?? [];
  const messageError = (message.meta?.error ?? '').trim();
  const recoveredFrom = message.meta?.recoveredFrom ?? null;
  const interrupted = message.meta?.interrupted === true;
  const answerLost = message.meta?.lost === true;
  const contentMatchesError =
    Boolean(messageError) && message.content.trim() === messageError;
  const showBody =
    timeline.length > 0 ||
    actions.length > 0 ||
    Boolean(reasoning) ||
    (Boolean(message.content.trim()) && !contentMatchesError);

  if (isUser) {
    if (message.meta?.formAnswers) {
      return <FormAnswersContent answers={message.meta.formAnswers} />;
    }
    return (
      <div className="max-w-[85%] self-end rounded-xl rounded-br-md border border-blue-500/30 bg-blue-600/20 px-4 py-2.5 text-slate-100">
        <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-blue-300">
          Вы
        </div>
        {message.content && (
          <SpecTokenText
            value={message.content}
            className="whitespace-pre-wrap break-words text-sm leading-relaxed"
          />
        )}
      </div>
    );
  }

  return (
    <div className="w-full self-start rounded-xl border border-slate-700/60 bg-[#2b2d30] px-4 py-3 text-slate-300">
      <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
        {role === 'assistant' ? 'AI' : message.role}
      </div>
      {recoveredFrom && (
        <div className="mb-3 rounded-lg border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-xs leading-relaxed text-amber-200">
          Штатное сохранение ответа было потеряно — ответ восстановлен из сессии OpenCode.
        </div>
      )}
      {interrupted && (
        <div className="mb-3 rounded-lg border border-amber-500/40 bg-amber-950/20 px-3 py-1.5 text-xs text-amber-200">
          Генерация остановлена пользователем.
        </div>
      )}
      {messageError && (
        <div className="mb-3 rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-2 text-xs leading-relaxed text-red-300">
          {answerLost && (
            <div className="mb-1 font-semibold uppercase tracking-wide text-red-200">
              Ответ от harness утерян
            </div>
          )}
          {messageError}
        </div>
      )}
      {showBody &&
        (timeline.length > 0 ? (
          <TimelineContent
            segments={timeline}
            actions={actions}
            projectPath={projectPath}
            rawTools={rawTools}
            sessionId={sessionId}
            messageId={message.id}
            files={generatedFiles}
          />
        ) : (
          <div className="flex flex-col gap-3">
            {reasoning && <ReasoningBlock content={reasoning} />}
            {actions.length > 0 && (
              <ActionTimeline
                actions={actions}
                projectPath={projectPath}
                rawMode={rawTools}
                sessionId={sessionId}
                messageId={message.id}
              />
            )}
            {role === 'assistant' ? (
              <>
                {generatedFiles.length > 0 && <ChangedFiles files={generatedFiles} inline />}
                <FinalAnswer content={message.content} />
              </>
            ) : (
              <>
                {generatedFiles.length > 0 && <ChangedFiles files={generatedFiles} inline />}
                <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-200">
                  {message.content}
                </div>
              </>
            )}
          </div>
        ))}
      {!showBody && generatedFiles.length > 0 && <ChangedFiles files={generatedFiles} />}
    </div>
  );
}

export function SessionMessageList({
  sessionId,
  messages,
  streaming,
  reasoningStreaming,
  liveStatus,
  pending,
  liveActions,
  liveTimeline,
  error,
  projectPath,
  rawTools,
}: SessionMessageListProps) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const lastSessionRef = useRef<string | null>(null);
  const autoScroll = useWorkspaceStore((s) => s.autoScroll);
  const fullWidth = useWorkspaceStore((s) => s.fullWidth);
  // Комментарий к действию (подсказка) не должен запускать автоскролл чата:
  // зависимости от сообщений и liveActions сворачиваем к значимым для ленты полям.
  const liveActionsScrollKey = liveActions
    .map(
      (action) =>
        `${action.id}:${action.status}:${action.title ?? ''}:${(action.output ?? '').length}:${(action.error ?? '').length}`,
    )
    .join('|');
  const messagesScrollKey = messages
    .map(
      (message) =>
        `${message.id}:${message.content.length}:${message.meta?.timeline?.length ?? 0}:${(message.meta?.reasoning ?? '').length}:${
          (message.actions ?? [])
            .map(
              (action) =>
                `${action.id}:${action.status}:${(action.output ?? '').length}:${(action.error ?? '').length}`,
            )
            .join(',')
        }`,
    )
    .join('|');

  // WebStorm Expand All / Collapse All для действий harness открытой AI-сессии:
  // Ctrl+Shift+= / Ctrl+Shift+Numpad+ раскрывает все действия,
  // Ctrl+Shift+- / Ctrl+Shift+Numpad- сворачивает все действия.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const command = getFoldAllShortcut(event);
      if (!command) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      setAllHarnessActionsOpen(messages, liveActions, command === 'expand-all');
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [messages, liveActions]);

  useLayoutEffect(() => {
    if (!autoScroll) return;
    const hasContent =
      messages.length > 0 ||
      Boolean(streaming || reasoningStreaming || pending || liveTimeline.length > 0 || error);
    if (!hasContent) return;
    const behavior: ScrollBehavior = lastSessionRef.current === sessionId ? 'smooth' : 'auto';
    bottomRef.current?.scrollIntoView({ behavior });
    lastSessionRef.current = sessionId;
  }, [
    autoScroll,
    sessionId,
    messagesScrollKey,
    streaming,
    reasoningStreaming,
    liveStatus,
    liveActionsScrollKey,
    liveTimeline,
    pending,
    error,
  ]);

  const showLive =
    Boolean(streaming || reasoningStreaming || pending || liveTimeline.length > 0);

  return (
    <div
      data-chat-scroll="true"
      tabIndex={-1}
      className="min-h-0 flex-1 overflow-y-auto p-5 outline-none"
    >
      <div
        className={`mx-auto flex w-full flex-col gap-3 ${fullWidth ? 'max-w-none' : 'max-w-3xl'}`}
      >
        {messages.map((message) => (
          <MessageBubble
            key={message.id}
            message={message}
            sessionId={sessionId}
            projectPath={projectPath}
            rawTools={rawTools}
          />
        ))}

        {showLive && (
          <div className="w-full self-start rounded-xl border border-slate-700/60 bg-[#2b2d30] px-4 py-3 text-slate-300">
            <div className="mb-2 flex items-center justify-between gap-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <span>AI</span>
              {pending && liveStatus && (
                <span className="flex items-center gap-1.5 normal-case tracking-normal text-blue-400">
                  <Loader2 size={12} className="animate-spin" />
                  <span>{liveStatus}</span>
                </span>
              )}
            </div>
            {liveTimeline.length > 0 ? (
              <TimelineContent
                segments={liveTimeline}
                actions={liveActions}
                streamingReasoning={Boolean(reasoningStreaming)}
                projectPath={projectPath}
                rawTools={rawTools}
                sessionId={sessionId}
              />
            ) : (
              <div className="text-sm leading-relaxed">
                {streaming ? (
                  <MarkdownContent content={streaming} />
                ) : reasoningStreaming ? (
                  <span className="text-slate-400">Модель рассуждает…</span>
                ) : (
                  <span className="text-slate-400">
                    {liveStatus || (pending ? 'Генерация ответа…' : '')}
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-2 text-sm text-red-300">
            {error}
          </div>
        )}

        <div ref={bottomRef} />
      </div>
    </div>
  );
}
