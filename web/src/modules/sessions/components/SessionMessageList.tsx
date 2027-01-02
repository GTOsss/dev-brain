import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type UIEvent as ReactUIEvent,
} from 'react';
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
import {
  liveAccordionKey,
  messageAccordionKey,
  messageHasHarnessDetails,
  setAllHarnessActionsOpen,
  useActionFoldingStore,
} from '../actionFolding';
import {
  HARNESS_STEP_EVENT,
  HARNESS_STEP_SELECTOR,
  reasoningHarnessStepKey,
} from '../harnessNavigation';
import { ActionTimeline } from './ActionTimeline';
import { HarnessDetailsAccordion } from './HarnessDetailsAccordion';
import { MessageAttachments } from './MessageAttachments';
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
  selectedStepKey = null,
  stepScope = 'live',
  accordionKey,
  live = false,
  liveStatus = null,
  error = null,
}: {
  segments: MessageTimelineSegment[];
  actions: MessageAction[];
  streamingReasoning?: boolean;
  projectPath?: string | null;
  rawTools?: boolean;
  sessionId?: string | null;
  messageId?: string | null;
  files?: string[];
  selectedStepKey?: string | null;
  stepScope?: string;
  accordionKey: string;
  live?: boolean;
  liveStatus?: string | null;
  error?: string | null;
}) {
  const actionsById = new Map(actions.map((action) => [action.id, action]));
  const detailNodes: ReactNode[] = [];
  const answerNodes: ReactNode[] = [];
  let pendingActions: MessageAction[] = [];
  let actionCount = 0;
  let reasoningCount = 0;
  let intermediateTextCount = 0;

  // Последний непустой текстовый сегмент — окончательный ответ LLM:
  // выделяем его и показываем изменённые файлы прямо перед ним.
  let finalTextIndex = -1;
  segments.forEach((segment, index) => {
    if (segment.type === 'text' && segment.content.trim()) finalTextIndex = index;
  });
  let filesRendered = false;

  const flushActions = (key: number) => {
    if (pendingActions.length === 0) return;
    actionCount += pendingActions.length;
    detailNodes.push(
      <ActionTimeline
        key={`actions-${key}`}
        actions={pendingActions}
        projectPath={projectPath}
        rawMode={rawTools}
        sessionId={sessionId}
        messageId={messageId}
        selectedStepKey={selectedStepKey}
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
      reasoningCount += 1;
      const isActive = streamingReasoning && index === segments.length - 1;
      const stepKey = reasoningHarnessStepKey(stepScope, index);
      detailNodes.push(
        <ReasoningBlock
          key={`reasoning-${index}`}
          content={segment.content}
          streaming={isActive}
          stepKey={stepKey}
          selected={selectedStepKey === stepKey}
        />,
      );
    } else {
      if (!segment.content.trim()) return;
      if (index === finalTextIndex) {
        if (files.length > 0) {
          answerNodes.push(<ChangedFiles key="files" files={files} inline />);
          filesRendered = true;
        }
        answerNodes.push(<FinalAnswer key={`text-${index}`} content={segment.content} />);
      } else {
        intermediateTextCount += 1;
        detailNodes.push(<MarkdownContent key={`text-${index}`} content={segment.content} />);
      }
    }
  });

  flushActions(segments.length);
  if (files.length > 0 && !filesRendered) {
    answerNodes.push(<ChangedFiles key="files" files={files} inline />);
  }
  const hasDetails = detailNodes.length > 0;
  if (!hasDetails && answerNodes.length === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      {hasDetails && (
        <HarnessDetailsAccordion
          accordionKey={accordionKey}
          actionCount={actionCount}
          reasoningCount={reasoningCount}
          intermediateTextCount={intermediateTextCount}
          live={live}
          liveStatus={liveStatus}
          error={error}
        >
          {detailNodes}
        </HarnessDetailsAccordion>
      )}
      {answerNodes}
    </div>
  );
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
  selectedStepKey,
}: {
  message: Message;
  sessionId?: string | null;
  projectPath?: string | null;
  rawTools?: boolean;
  selectedStepKey?: string | null;
}) {
  const stepScope = `message:${message.id}`;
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
    const attachments = message.meta?.attachments ?? [];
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
        {attachments.length > 0 && sessionId && (
          <MessageAttachments sessionId={sessionId} attachments={attachments} />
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
            selectedStepKey={selectedStepKey}
            stepScope={stepScope}
            accordionKey={messageAccordionKey(message.id)}
            error={messageError || null}
          />
        ) : (
          <div className="flex flex-col gap-3">
            {(reasoning.trim() || actions.length > 0) && (
              <HarnessDetailsAccordion
                accordionKey={messageAccordionKey(message.id)}
                actionCount={actions.length}
                reasoningCount={reasoning.trim() ? 1 : 0}
                error={messageError || null}
              >
                {reasoning.trim() && (
                  <ReasoningBlock
                    content={reasoning}
                    stepKey={reasoningHarnessStepKey(stepScope, 0)}
                    selected={selectedStepKey === reasoningHarnessStepKey(stepScope, 0)}
                  />
                )}
                {actions.length > 0 && (
                  <ActionTimeline
                    actions={actions}
                    projectPath={projectPath}
                    rawMode={rawTools}
                    sessionId={sessionId}
                    messageId={message.id}
                    selectedStepKey={selectedStepKey}
                  />
                )}
              </HarnessDetailsAccordion>
            )}
            {role === 'assistant' ? (
              <>
                {generatedFiles.length > 0 && <ChangedFiles files={generatedFiles} inline />}
                {message.content.trim() && <FinalAnswer content={message.content} />}
              </>
            ) : (
              <>
                {generatedFiles.length > 0 && <ChangedFiles files={generatedFiles} inline />}
                {message.content && (
                  <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-200">
                    {message.content}
                  </div>
                )}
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
  const feedRef = useRef<HTMLDivElement>(null);
  const lastSessionRef = useRef<string | null>(null);
  const autoScroll = useWorkspaceStore((s) => s.autoScroll);
  const fullWidth = useWorkspaceStore((s) => s.fullWidth);
  // Выделение хранится вместе с id сессии: в другую сессию оно не протекает
  // даже на один рендер до сброса эффектом.
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const [selectedStep, setSelectedStep] = useState<{
    sessionId: string | null;
    key: string;
  } | null>(null);
  const selectedStepKey =
    selectedStep && selectedStep.sessionId === sessionId ? selectedStep.key : null;
  const selectedStepKeyRef = useRef<string | null>(null);
  selectedStepKeyRef.current = selectedStepKey;
  // Автопрокрутка к низу работает только пока пользователь «приклеен» к низу ленты:
  // ручная прокрутка вверх или навигация по шагам отключают её до возврата к низу.
  const pinnedToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const prevAutoScrollRef = useRef(autoScroll);
  const showLive =
    Boolean(streaming || reasoningStreaming || pending || liveTimeline.length > 0);
  // Состояние раскрытия аккордеона live-сообщения должно пережить его
  // превращение в сохранённое сообщение (и разрез ответа формой).
  const prevAccordionRenderRef = useRef<{
    sessionId: string | null;
    liveShown: boolean;
    messageIds: Set<string>;
  } | null>(null);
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

  // WebStorm Expand All / Collapse All для деталей harness открытой AI-сессии:
  // Ctrl+Shift+= / Ctrl+Shift+Numpad+ раскрывает аккордеоны, действия и рассуждения,
  // Ctrl+Shift+- / Ctrl+Shift+Numpad- сворачивает всё к представлению по умолчанию.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const command = getFoldAllShortcut(event);
      if (!command) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      setAllHarnessActionsOpen(messages, liveActions, command === 'expand-all', sessionId);
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [messages, liveActions, sessionId]);

  // Передаём ручное/командное раскрытие аккордеона live-сообщения сохранённому
  // сообщению, когда live исчезает (до отрисовки, без «мигания» свёрнутым).
  useLayoutEffect(() => {
    const previous = prevAccordionRenderRef.current;
    const currentMessageIds = new Set(messages.map((message) => message.id));
    if (
      previous &&
      previous.sessionId === sessionId &&
      previous.liveShown &&
      !showLive
    ) {
      const fold = useActionFoldingStore.getState();
      const liveKey = liveAccordionKey(sessionId);
      if (fold.accordions[liveKey]) {
        const targets = messages.filter(
          (message) =>
            !previous.messageIds.has(message.id) &&
            String(message.role).toLowerCase() !== 'user' &&
            messageHasHarnessDetails(message),
        );
        for (const target of targets) {
          fold.transferAccordionState(liveKey, messageAccordionKey(target.id));
        }
      }
      if (!pending) fold.setAccordionOpen(liveKey, false);
    }
    prevAccordionRenderRef.current = {
      sessionId,
      liveShown: showLive,
      messageIds: currentMessageIds,
    };
  }, [sessionId, showLive, messages, pending]);

  // Сброс выделения при смене сессии и «привязки» автопрокрутки к низу.
  useEffect(() => {
    selectedStepKeyRef.current = null;
    setSelectedStep(null);
    pinnedToBottomRef.current = true;
    lastScrollTopRef.current = 0;
  }, [sessionId]);

  // Выбранный шаг мог исчезнуть (например, live-сообщение заменилось сохранённым):
  // сбрасываем «повисшее» выделение.
  useEffect(() => {
    if (!selectedStepKey) return;
    const feed = feedRef.current;
    if (!feed) return;
    const exists = Array.from(
      feed.querySelectorAll<HTMLElement>(HARNESS_STEP_SELECTOR),
    ).some((step) => step.dataset.harnessStepKey === selectedStepKey);
    if (!exists) {
      selectedStepKeyRef.current = null;
      setSelectedStep(null);
    }
  }, [selectedStepKey, messages, liveTimeline, liveActions]);

  // Ctrl/Cmd+Shift+Alt+↑/↓ в AI-чате (событие приходит из AppLayout):
  // последовательный обход шагов harness (рассуждения и действия, включая live).
  useEffect(() => {
    const handleStepNavigation = (event: Event) => {
      const detail = (event as CustomEvent<{ direction?: string }>).detail;
      const direction = detail?.direction;
      if (direction !== 'prev' && direction !== 'next') return;
      const feed = feedRef.current;
      if (!feed) return;
      const steps = Array.from(feed.querySelectorAll<HTMLElement>(HARNESS_STEP_SELECTOR));
      if (steps.length === 0) {
        selectedStepKeyRef.current = null;
        setSelectedStep(null);
        return;
      }
      const currentKey = selectedStepKeyRef.current;
      const currentIndex = currentKey
        ? steps.findIndex((step) => step.dataset.harnessStepKey === currentKey)
        : -1;
      let nextIndex: number;
      if (currentIndex < 0) {
        nextIndex = direction === 'next' ? 0 : steps.length - 1;
      } else if (direction === 'next') {
        nextIndex = Math.min(steps.length - 1, currentIndex + 1);
      } else {
        nextIndex = Math.max(0, currentIndex - 1);
      }
      const nextStep = steps[nextIndex];
      const nextKey = nextStep.dataset.harnessStepKey ?? null;
      selectedStepKeyRef.current = nextKey;
      setSelectedStep(nextKey ? { sessionId: sessionIdRef.current, key: nextKey } : null);
      // Шаг внутри свёрнутого аккордеона деталей harness должен стать видимым:
      // раскрываем аккордеон (сам шаг остаётся в прежнем состоянии раскрытия).
      const accordion = nextStep.closest<HTMLDetailsElement>('[data-harness-accordion="true"]');
      if (accordion) {
        const accordionKey = accordion.dataset.harnessAccordionKey;
        if (accordionKey) {
          useActionFoldingStore.getState().setAccordionOpen(accordionKey, true);
        }
        if (!accordion.open) accordion.open = true;
        accordion.dataset.harnessAccordionOpen = 'true';
      }
      // Пользователь ушёл смотреть историю/шаги — live-обновления не должны
      // возвращать ленту вниз, пока он снова не прокрутит её к низу.
      pinnedToBottomRef.current = false;
      nextStep.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    window.addEventListener(HARNESS_STEP_EVENT, handleStepNavigation);
    return () => window.removeEventListener(HARNESS_STEP_EVENT, handleStepNavigation);
  }, []);

  const handleFeedScroll = (event: ReactUIEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    const top = element.scrollTop;
    const previousTop = lastScrollTopRef.current;
    lastScrollTopRef.current = top;
    const distanceFromBottom = element.scrollHeight - top - element.clientHeight;
    if (distanceFromBottom <= 24) {
      pinnedToBottomRef.current = true;
      return;
    }
    // Прокрутка вверх (колесо/клавиши/скролбар/навигация по шагам) снимает «привязку» к низу.
    if (top < previousTop - 1) {
      pinnedToBottomRef.current = false;
    }
  };

  useLayoutEffect(() => {
    if (!autoScroll) {
      prevAutoScrollRef.current = false;
      return;
    }
    if (!prevAutoScrollRef.current) {
      prevAutoScrollRef.current = true;
      pinnedToBottomRef.current = true;
    }
    const hasContent =
      messages.length > 0 ||
      Boolean(streaming || reasoningStreaming || pending || liveTimeline.length > 0 || error);
    if (!hasContent) return;
    const sessionChanged = lastSessionRef.current !== sessionId;
    if (sessionChanged) {
      pinnedToBottomRef.current = true;
      lastSessionRef.current = sessionId;
    }
    if (!pinnedToBottomRef.current) return;
    const behavior: ScrollBehavior = sessionChanged ? 'auto' : 'smooth';
    bottomRef.current?.scrollIntoView({ behavior });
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

  return (
    <div
      ref={feedRef}
      data-chat-scroll="true"
      tabIndex={-1}
      onScroll={handleFeedScroll}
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
            selectedStepKey={selectedStepKey}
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
                selectedStepKey={selectedStepKey}
                stepScope="live"
                accordionKey={liveAccordionKey(sessionId)}
                live
                liveStatus={liveStatus}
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
