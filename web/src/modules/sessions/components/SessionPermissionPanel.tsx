import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Loader2, Sparkles, X } from 'lucide-react';
import type { MessageAction, SessionPermission } from '@/shared/types';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { formatMetadataFields, formatToolInput } from '../toolDisplay';
import { HintMarkdown } from './HintMarkdown';

const HINT_SCROLL_STEP = 40;

interface SessionPermissionPanelProps {
  permission: SessionPermission;
  permissionsCount: number;
  projectPath?: string | null;
  onReply: (
    requestId: string,
    decision: 'once' | 'reject',
    message?: string,
  ) => Promise<void>;
  /** true — панель внутри фиксированного нижнего дока (безопасный режим). */
  docked?: boolean;
}

function buildDisplayAction(permission: SessionPermission): MessageAction {
  if (permission.action) return permission.action;
  const request = permission.request;
  return {
    id: request.id,
    tool: request.action || '',
    status: 'running',
    input: request.metadata ?? {},
  };
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const editable = target.closest?.('[contenteditable]');
  if (editable && editable.getAttribute('contenteditable') !== 'false') return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA';
}

export function SessionPermissionPanel({
  permission,
  permissionsCount,
  projectPath,
  onReply,
  docked = true,
}: SessionPermissionPanelProps) {
  const request = permission.request;
  const action = buildDisplayAction(permission);
  const toolDisplay = formatToolInput(action, projectPath);
  const metadataFields = formatMetadataFields(request.metadata, projectPath);
  const hint = permission.hint || permission.action?.comment?.text || '';
  const hintAssessment =
    permission.hintAssessment ?? permission.action?.comment?.assessment ?? null;
  const hintLoading = Boolean(permission.hintLoading);
  const hintError = permission.hintError ?? null;
  const fullWidth = useWorkspaceStore((s) => s.fullWidth);
  const [submitting, setSubmitting] = useState<'once' | 'reject' | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const hintScrollRef = useRef<HTMLDivElement>(null);
  const busy = submitting !== null;

  const showHintArea = Boolean(
    hintLoading || hint || hintError || permission.action?.comment?.text,
  );

  const reply = useCallback(
    async (decision: 'once' | 'reject') => {
      if (busy) return;
      setLocalError(null);
      setSubmitting(decision);
      try {
        await onReply(request.id, decision);
      } catch (error) {
        setSubmitting(null);
        setLocalError(
          error instanceof Error
            ? error.message
            : 'Не удалось отправить решение по действию',
        );
      }
    },
    [busy, onReply, request.id],
  );

  // Новая карточка/новый запрос — подсказка начинается с верхнего края.
  // Во время стриминга и после него scrollTop не трогаем: позиция пользователя сохраняется.
  useEffect(() => {
    const element = hintScrollRef.current;
    if (element) element.scrollTop = 0;
  }, [request.id]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      if (isEditableTarget(event.target)) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        void reply('once');
      } else if (event.key === 'Backspace') {
        event.preventDefault();
        event.stopPropagation();
        void reply('reject');
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [reply]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      const element = event.shiftKey
        ? panelRef.current?.querySelector<HTMLElement>('[data-permission-command="true"]')
        : hintScrollRef.current;
      if (!element) return;
      if (element.scrollHeight <= element.clientHeight) return;
      event.preventDefault();
      event.stopPropagation();
      const step = event.key === 'ArrowDown' ? HINT_SCROLL_STEP : -HINT_SCROLL_STEP;
      element.scrollTop += step;
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, []);

  const resources = request.resources ?? [];
  const fallbackLabel = request.action || action.tool || 'Действие harness';
  const harnessTool = action.tool.trim() || request.action.trim() || fallbackLabel;
  const shellName = toolDisplay.shell?.trim();
  const harnessToolLabel =
    shellName && shellName.toLowerCase() !== harnessTool.toLowerCase()
      ? `${harnessTool} (${shellName})`
      : harnessTool;

  return (
    <div
      className={
        docked
          ? 'flex h-full min-h-0 flex-col border-t border-black/40 bg-[#2b2d30] px-4 py-3'
          : 'shrink-0 border-t border-black/40 bg-[#2b2d30] px-4 py-3'
      }
    >
      <div
        className={`mx-auto w-full ${
          docked ? 'flex h-full min-h-0 flex-col' : ''
        } ${fullWidth ? 'max-w-none' : 'max-w-3xl'}`}
      >
        <div
          ref={panelRef}
          role="region"
          aria-label="Подтверждение действия harness"
          className={`overflow-hidden rounded-xl border border-amber-500/50 bg-[#25272b] shadow-lg shadow-black/20 ${
            docked ? 'flex h-full min-h-0 flex-col' : ''
          }`}
        >
          <div
            className={
              docked
                ? 'flex min-h-0 flex-1 flex-col gap-2 px-3.5 py-3 text-xs'
                : 'flex max-h-[46vh] flex-col gap-2 overflow-y-auto px-3.5 py-3 text-xs'
            }
          >
            <div
              data-permission-tool="true"
              className="flex shrink-0 items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400"
            >
              <span>Инструмент harness:</span>
              <span className="font-mono normal-case text-amber-300">{harnessToolLabel}</span>
            </div>

            {toolDisplay.command !== undefined ? (
              <pre
                data-permission-command="true"
                className="max-h-24 shrink-0 overflow-auto whitespace-pre-wrap break-words rounded-md bg-black/30 p-2 font-mono text-[11px] text-slate-200"
              >
                {toolDisplay.command}
              </pre>
            ) : resources.length > 0 ? (
              <pre
                data-permission-command="true"
                className="max-h-24 shrink-0 overflow-auto whitespace-pre-wrap break-words rounded-md bg-black/30 p-2 font-mono text-[11px] text-slate-200"
              >
                {resources.join('\n')}
              </pre>
            ) : (
              <div
                data-permission-command="true"
                className="shrink-0 break-words rounded-md bg-black/20 px-2 py-1.5 text-sm text-slate-200"
              >
                {fallbackLabel}
              </div>
            )}

            {showHintArea && (
              <div
                ref={hintScrollRef}
                data-permission-hint="true"
                className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] rounded-md border border-blue-500/30 bg-blue-950/20 p-2"
                style={{
                  overflowY: 'auto',
                  scrollbarGutter: 'stable',
                }}
              >
                <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-blue-300">
                  <span className="flex items-center gap-1.5">
                    {hintLoading ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Sparkles size={12} />
                    )}
                    Подсказка LLM
                  </span>
                  {hintAssessment && (
                    <>
                      <span
                        data-assessment="risk"
                        title="Оценка опасности по 10-балльной шкале"
                        className={`inline-flex items-center rounded-md border px-1.5 py-px font-mono text-[10px] normal-case ${
                          hintAssessment.risk >= 9
                            ? 'border-red-500/50 bg-red-950/50 text-red-200'
                            : hintAssessment.risk >= 7
                              ? 'border-orange-500/50 bg-orange-950/50 text-orange-200'
                              : hintAssessment.risk >= 4
                                ? 'border-amber-500/50 bg-amber-950/50 text-amber-200'
                                : 'border-emerald-500/50 bg-emerald-950/50 text-emerald-200'
                        }`}
                      >
                        Опасность {hintAssessment.risk}/10
                      </span>
                      <span
                        data-assessment="effect"
                        title="Характер действия"
                        className={`inline-flex items-center rounded-md border px-1.5 py-px text-[10px] normal-case ${
                          hintAssessment.effect === 'destructive'
                            ? 'border-red-500/50 bg-red-950/50 text-red-200'
                            : hintAssessment.effect === 'write'
                              ? 'border-amber-500/50 bg-amber-950/50 text-amber-200'
                              : 'border-slate-500/50 bg-slate-800/60 text-slate-200'
                        }`}
                      >
                        {hintAssessment.effect === 'destructive'
                          ? 'Разрушительное действие'
                          : hintAssessment.effect === 'write'
                            ? 'Изменяет систему'
                            : 'Только чтение'}
                      </span>
                      {hintAssessment.sensitivity !== 'none' && (
                        <span
                          data-assessment="sensitivity"
                          title="Чувствительность данных"
                          className={`inline-flex items-center rounded-md border px-1.5 py-px text-[10px] normal-case ${
                            hintAssessment.sensitivity === 'secret'
                              ? 'border-red-500/50 bg-red-950/50 text-red-200'
                              : 'border-orange-500/50 bg-orange-950/50 text-orange-200'
                          }`}
                        >
                          {hintAssessment.sensitivity === 'secret'
                            ? 'Секреты и ключи'
                            : 'Персональные данные'}
                        </span>
                      )}
                    </>
                  )}
                </div>
                {hintError ? (
                  <div className="rounded-md border border-red-500/40 bg-red-950/30 p-2 text-[11px] leading-relaxed text-red-300">
                    Не удалось получить подсказку LLM: {hintError}
                  </div>
                ) : hint ? (
                  <HintMarkdown content={hint} />
                ) : (
                  <div className="text-sm text-slate-400">
                    Генерируется подсказка о том, что делает действие…
                  </div>
                )}
              </div>
            )}

            {localError && (
              <div className="shrink-0 rounded-md border border-red-500/40 bg-red-950/30 p-2 text-[11px] leading-relaxed text-red-300">
                {localError}
              </div>
            )}

            <div
              className={
                showHintArea
                  ? 'shrink-0'
                  : 'min-h-0 flex-1 overflow-y-auto'
              }
            >
              {metadataFields.length > 0 && (
                <details className="rounded-md border border-slate-700/60 bg-black/20 p-2">
                  <summary className="cursor-pointer text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    Детали действия
                  </summary>
                  <div className="mt-2 max-h-40 space-y-1.5 overflow-y-auto">
                    {metadataFields.map((field, index) => (
                      <div key={`${field.key}-${index}`}>
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                          {field.label}
                        </div>
                        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-slate-300">
                          {field.value}
                        </pre>
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-700/70 bg-[#2b2d30] px-3.5 py-2.5">
            {permissionsCount > 1 ? (
              <div className="min-w-0 text-[11px] text-slate-400">
                Ещё запросов: {permissionsCount - 1}
              </div>
            ) : (
              <div />
            )}
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                disabled={busy}
                title="Отклонить (Backspace)"
                onClick={() => void reply('reject')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs font-medium text-red-200 transition hover:border-red-400/60 hover:bg-red-900/40 disabled:cursor-default disabled:opacity-50"
              >
                {submitting === 'reject' ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <X size={14} />
                )}
                Отклонить
              </button>
              <button
                type="button"
                disabled={busy}
                title="Разрешить (Enter)"
                onClick={() => void reply('once')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white shadow-md shadow-emerald-950/30 transition hover:bg-emerald-500 disabled:cursor-default disabled:bg-slate-600 disabled:shadow-none"
              >
                {submitting === 'once' ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Check size={14} />
                )}
                Разрешить
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
