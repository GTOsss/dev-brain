import { useState, type MouseEvent } from 'react';
import {
  CheckCircle2,
  ChevronRight,
  Circle,
  Loader2,
  MessageCircleQuestionMark,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { MessageAction } from '@/shared/types';
import { MarkdownContent } from '@/shared/ui/MarkdownContent';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { useActionFoldingStore } from '../actionFolding';
import { actionHarnessStepKey } from '../harnessNavigation';
import { useSessionsStore } from '../store';
import {
  formatMetadataFields,
  formatToolInput,
  type ToolInputField,
} from '../toolDisplay';

interface ActionTimelineProps {
  actions: MessageAction[];
  label?: string;
  projectPath?: string | null;
  rawMode?: boolean;
  sessionId?: string | null;
  messageId?: string | null;
  /** Ключ текущего выбранного шага harness (для подсветки действия). */
  selectedStepKey?: string | null;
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

function FieldsList({
  fields,
  muted = false,
  unlimitedHeight = false,
}: {
  fields: ToolInputField[];
  muted?: boolean;
  unlimitedHeight?: boolean;
}) {
  return (
    <div className="space-y-2">
      {fields.map((field, index) => (
        <div key={`${field.key}-${index}`}>
          <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            {field.label}
          </div>
          <pre
            className={`whitespace-pre-wrap break-words rounded-md bg-black/30 p-2 font-mono text-[11px] ${
              unlimitedHeight ? '' : 'max-h-60 overflow-auto'
            } ${muted ? 'text-slate-400' : 'text-slate-300'}`}
          >
            {field.value}
          </pre>
        </div>
      ))}
    </div>
  );
}

function MetadataTiles({
  fields,
  muted = false,
  unlimitedHeight = false,
}: {
  fields: ToolInputField[];
  muted?: boolean;
  unlimitedHeight?: boolean;
}) {
  return (
    <div className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(160px,1fr))]">
      {fields.map((field, index) => (
        <div
          key={`${field.key}-${index}`}
          className={`min-w-0 rounded-md bg-black/30 p-2 ${
            field.multiline ? 'col-span-full' : ''
          }`}
        >
          <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            {field.label}
          </div>
          <pre
            className={`whitespace-pre-wrap break-words font-mono text-[11px] ${
              unlimitedHeight ? '' : field.multiline ? 'max-h-40 overflow-auto' : ''
            } ${muted ? 'text-slate-400' : 'text-slate-300'}`}
          >
            {field.value}
          </pre>
        </div>
      ))}
    </div>
  );
}

function ActionItem({
  action,
  projectPath,
  rawMode,
  sessionId,
  messageId,
  selected,
}: {
  action: MessageAction;
  projectPath?: string | null;
  rawMode: boolean;
  sessionId?: string | null;
  messageId?: string | null;
  selected: boolean;
}) {
  const openStored = useActionFoldingStore((state) => Boolean(state.expanded[action.id]));
  const setOpen = useActionFoldingStore((state) => state.setOpen);
  const alwaysOpen = useWorkspaceStore((state) => state.alwaysOpenActions);
  const unlimitedHeight = useWorkspaceStore((state) => state.blockHeightUnlimited);
  const requestActionComment = useSessionsStore((state) => state.requestActionComment);
  const streamingComment = useSessionsStore((state) =>
    messageId ? state.actionCommentStreaming[`${messageId}:${action.id}`] ?? '' : '',
  );
  const [commentLoading, setCommentLoading] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const open = alwaysOpen || openStored;
  const commentText = action.comment?.text || streamingComment;
  const hasComment = Boolean(commentText);
  const preOverflow = (maxHeightClass: string) =>
    `${unlimitedHeight ? '' : `${maxHeightClass} overflow-auto `}whitespace-pre-wrap break-words rounded-md`;

  const duration =
    action.startedAt && action.finishedAt && action.finishedAt >= action.startedAt
      ? `${action.finishedAt - action.startedAt} мс`
      : null;
  const inputText = formatValue(action.input);
  const outputText = formatValue(action.output);
  const toolDisplay = formatToolInput(action, projectPath);
  const metadataFields = formatMetadataFields(action.metadata, projectPath);
  const summaryText = rawMode
    ? action.title || action.status
    : toolDisplay.summary || action.title || action.status;
  const showStructuredInput =
    toolDisplay.command !== undefined || toolDisplay.fields.length > 0;
  const canExplain = Boolean(sessionId && messageId && toolDisplay.command !== undefined);

  const handleExplain = async (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (!sessionId || !messageId) return;
    if (!alwaysOpen) setOpen(action.id, true);
    if (action.comment?.text || commentLoading) return;
    setCommentError(null);
    setCommentLoading(true);
    try {
      await requestActionComment(messageId, action.id);
    } catch (error) {
      setCommentError(
        error instanceof Error ? error.message : 'Не удалось получить объяснение',
      );
    } finally {
      setCommentLoading(false);
    }
  };

  return (
    <details
      open={open}
      data-harness-action={action.id}
      data-harness-step="action"
      data-harness-step-key={actionHarnessStepKey(action.id)}
      data-harness-step-selected={selected ? 'true' : undefined}
      aria-current={selected ? 'step' : undefined}
      onToggle={(event) => {
        if (alwaysOpen) {
          if (!event.currentTarget.open) event.currentTarget.open = true;
          return;
        }
        const nextOpen = event.currentTarget.open;
        if (nextOpen !== open) setOpen(action.id, nextOpen);
      }}
      className={`group ${selected ? 'harness-step-selected' : ''}`}
    >
      <summary
        className={`flex list-none items-center gap-2 px-2.5 py-1.5 text-xs text-slate-300 transition ${
          alwaysOpen ? 'cursor-default' : 'cursor-pointer hover:bg-white/5'
        }`}
      >
        <ChevronRight
          size={13}
          className="shrink-0 text-slate-500 transition-transform group-open:rotate-90"
        />
        <StatusIcon status={action.status} />
        <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 font-mono text-[11px] text-slate-200">
          {action.tool}
        </span>
        <span className="min-w-0 flex-1 truncate" title={summaryText}>
          {summaryText}
        </span>
        {canExplain && (
          <button
            type="button"
            onClick={handleExplain}
            disabled={commentLoading}
            title={
              hasComment
                ? 'Показать объяснение LLM'
                : 'Объяснить действие с помощью LLM'
            }
            aria-label="Объяснить действие с помощью LLM"
            className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded transition hover:bg-white/10 hover:text-blue-300 disabled:cursor-wait ${
              hasComment ? 'text-blue-400' : 'text-slate-400'
            }`}
          >
            {commentLoading ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <MessageCircleQuestionMark size={13} />
            )}
          </button>
        )}
        {duration && <span className="shrink-0 text-[10px] text-slate-500">{duration}</span>}
      </summary>
      <div className="space-y-2 border-t border-slate-700/50 bg-[#1e1f22] px-3 py-2 text-xs">
        {commentText && (
          <div className="rounded-md border border-blue-500/30 bg-blue-950/20 p-2">
            <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-blue-300">
              {commentLoading && !action.comment?.text ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <MessageCircleQuestionMark size={12} />
              )}
              Объяснение LLM
            </div>
            <MarkdownContent
              content={commentText}
              className="text-[14px] leading-relaxed"
            />
          </div>
        )}
        {commentError && (
          <div className="rounded-md border border-red-500/40 bg-red-950/30 p-2 text-[11px] leading-relaxed text-red-300">
            {commentError}
          </div>
        )}
        {rawMode ? (
          <>
            {inputText && (
              <div>
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  Вход
                </div>
                <pre className={`${preOverflow('max-h-52')} bg-black/30 p-2 font-mono text-[11px] text-slate-300`}>
                  {inputText}
                </pre>
              </div>
            )}
            {outputText && (
              <div>
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  Результат
                </div>
                <pre className={`${preOverflow('max-h-60')} bg-black/50 p-2 font-mono text-[11px] text-slate-200`}>
                  {outputText}
                </pre>
              </div>
            )}
            {action.error && (
              <div>
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-red-400">
                  Ошибка
                </div>
                <pre className={`${preOverflow('max-h-40')} border border-red-500/30 bg-red-950/30 p-2 font-mono text-[11px] text-red-300`}>
                  {action.error}
                </pre>
              </div>
            )}
            {metadataFields.length > 0 && (
              <div>
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  Метаданные
                </div>
                <MetadataTiles
                  fields={metadataFields}
                  muted
                  unlimitedHeight={unlimitedHeight}
                />
              </div>
            )}
          </>
        ) : (
          <>
            {showStructuredInput && (
              <div className="space-y-2">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  Вход
                </div>
                {toolDisplay.command !== undefined && (
                  <div>
                    <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                      <span>Команда</span>
                      {toolDisplay.shell && (
                        <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] normal-case tracking-normal text-slate-200">
                          {toolDisplay.shell}
                        </span>
                      )}
                    </div>
                    <pre className={`${preOverflow('max-h-52')} bg-black/30 p-2 font-mono text-[11px] text-slate-300`}>
                      {toolDisplay.command}
                    </pre>
                  </div>
                )}
                {toolDisplay.fields.length > 0 && (
                  <FieldsList fields={toolDisplay.fields} unlimitedHeight={unlimitedHeight} />
                )}
              </div>
            )}
            {outputText && (
              <div>
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  Результат
                </div>
                <pre className={`${preOverflow('max-h-60')} bg-black/50 p-2 font-mono text-[11px] text-slate-200`}>
                  {outputText}
                </pre>
              </div>
            )}
            {action.error && (
              <div>
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-red-400">
                  Ошибка
                </div>
                <pre className={`${preOverflow('max-h-40')} border border-red-500/30 bg-red-950/30 p-2 font-mono text-[11px] text-red-300`}>
                  {action.error}
                </pre>
              </div>
            )}
            {metadataFields.length > 0 && (
              <div>
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  Метаданные
                </div>
                <MetadataTiles
                  fields={metadataFields}
                  muted
                  unlimitedHeight={unlimitedHeight}
                />
              </div>
            )}
          </>
        )}
      </div>
    </details>
  );
}

export function ActionTimeline({
  actions,
  label = 'Действия OpenCode',
  projectPath,
  rawMode = false,
  sessionId,
  messageId,
  selectedStepKey = null,
}: ActionTimelineProps) {
  if (!actions.length) return null;

  return (
    <div className="overflow-hidden rounded-lg border border-slate-700/60 bg-[#25272b]">
      <div className="flex items-center gap-1.5 border-b border-slate-700/60 px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        <Wrench size={12} />
        {label} ({actions.length})
      </div>
      <div className="divide-y divide-slate-700/50">
        {actions.map((action, index) => (
          <ActionItem
            key={`${action.id}-${index}`}
            action={action}
            projectPath={projectPath}
            rawMode={rawMode}
            sessionId={sessionId}
            messageId={messageId}
            selected={selectedStepKey === actionHarnessStepKey(action.id)}
          />
        ))}
      </div>
    </div>
  );
}
