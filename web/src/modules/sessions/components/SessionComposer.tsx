import { FormEvent, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Eye, GitBranch, Loader2, Send, ShieldCheck } from 'lucide-react';
import type { OpencodeContextUsage, SessionWorktree } from '@/shared/types';
import {
  extractSpecRelativePaths,
  extractTaskRelativePaths,
  insertSpecTokenAt,
  normalizeRefToken,
  removeSpecTokenOccurrences,
} from '@/shared/specPaths';
import { SESSION_SAFE_MODE_SHORTCUT, SESSION_WORKTREE_SHORTCUT } from '@/shared/ui/shortcuts';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { readSessionDraft, writeSessionDraft } from '../drafts';
import { resolveWorktreeToggle } from '../composerTaskState';
import { ContextUsageBadge } from './ContextUsageBadge';
import { SpecTokenInput, type SpecTokenInputHandle } from './SpecTokenInput';

export interface ComposerInsertRequest {
  id: number;
  sessionId: string;
  /** Пути внутри `.spec/` или полные токены задач (`/.task-manager/...`). */
  insert?: string[];
  /** Пути внутри `.spec/` или полные токены задач (`/.task-manager/...`). */
  remove?: string[];
  /** Перевести фокус в композер и поставить курсор после вставленного фрагмента. */
  focusComposer?: boolean;
}

interface SessionComposerProps {
  sessionId: string;
  onSend: (content: string) => Promise<void>;
  disabled?: boolean;
  safeMode?: boolean;
  onToggleSafeMode?: () => void;
  /** Режим только чтения (RO): harness только читает и ищет в проекте. */
  roMode?: boolean;
  onToggleRoMode?: () => void;
  /** Сессионный worktree: если ещё не создан, тумблер включает отдельную ветку вручную. */
  worktree?: SessionWorktree | null;
  /** Пользователь явно выключил автоветку для задачи в черновике (до отправки). */
  worktreeDisabled?: boolean;
  /** Сессия уже запускалась/отправляла сообщения — отменить ветку тумблером нельзя. */
  sessionStarted?: boolean;
  onEnableWorktree?: () => void;
  onDisableWorktree?: () => void;
  enablingWorktree?: boolean;
  /** Ошибка последней операции с worktree (создание/отмена). */
  worktreeError?: string | null;
  /** true — показывать подсказку Alt-связки (пользователь удерживает Alt). */
  showAltShortcut?: boolean;
  /** Снимок контекстного окна активной сессии для компактного бейджа рядом с отправкой. */
  contextUsage?: OpencodeContextUsage | null;
  /** true — композер внутри фиксированного нижнего дока (безопасный режим). */
  docked?: boolean;
  /** Внешняя вставка/удаление путей `.spec/` (выбор в SpecPicker). */
  insertRequest?: ComposerInsertRequest | null;
  /** Запрос из `insertRequest` применён — владелец может считать его одноразовым. */
  onInsertRequestApplied?: (id: number) => void;
  /** Синхронизация отмеченных в дереве спецификации путей с чипами черновика. */
  onSpecTokensChange?: (relativePaths: string[]) => void;
  /** Синхронизация отмеченных в дереве задач путей `.task-manager/...` с чипами черновика. */
  onTaskTokensChange?: (taskPaths: string[]) => void;
}

export function SessionComposer({
  sessionId,
  onSend,
  disabled = false,
  safeMode = false,
  onToggleSafeMode,
  roMode = false,
  onToggleRoMode,
  worktree = null,
  worktreeDisabled = false,
  sessionStarted = false,
  onEnableWorktree,
  onDisableWorktree,
  enablingWorktree = false,
  worktreeError = null,
  showAltShortcut = false,
  contextUsage = null,
  docked = true,
  insertRequest = null,
  onInsertRequestApplied,
  onSpecTokensChange,
  onTaskTokensChange,
}: SessionComposerProps) {
  const [input, setInput] = useState(() => readSessionDraft(sessionId));
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const pendingFocusOffsetRef = useRef<number | null>(null);
  const editorRef = useRef<SpecTokenInputHandle>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const composerFocusedRef = useRef(false);
  const busyRef = useRef(false);
  const inputValueRef = useRef(input);
  const lastInsertIdRef = useRef<number | null>(null);
  const fullWidth = useWorkspaceStore((s) => s.fullWidth);

  const applyInput = (value: string) => {
    inputValueRef.current = value;
    setInput(value);
    writeSessionDraft(sessionId, value);
  };

  useEffect(() => {
    if (!insertRequest || insertRequest.sessionId !== sessionId) return;
    if (lastInsertIdRef.current === insertRequest.id) return;
    lastInsertIdRef.current = insertRequest.id;
    if (disabled) {
      // В заблокированном композере (идёт генерация или нет соединения)
      // вставка/удаление чипов не применяется к черновику.
      onInsertRequestApplied?.(insertRequest.id);
      return;
    }
    const editor = editorRef.current;
    let next = inputValueRef.current;
    let caret = editor?.getCaretOffset() ?? next.length;
    for (const relativePath of insertRequest.remove ?? []) {
      const token = normalizeRefToken(relativePath);
      const result = removeSpecTokenOccurrences(next, caret, token);
      next = result.value;
      caret = result.caret;
    }
    for (const relativePath of insertRequest.insert ?? []) {
      const token = normalizeRefToken(relativePath);
      const result = insertSpecTokenAt(next, caret, token);
      next = result.value;
      caret = result.caret;
    }
    editor?.setCaretOffset(caret);
    if (next !== inputValueRef.current) {
      applyInput(next);
    }
    if (insertRequest.focusComposer) {
      pendingFocusOffsetRef.current = caret;
      setFocusTick((previous) => previous + 1);
    }
    onInsertRequestApplied?.(insertRequest.id);
  }, [insertRequest, sessionId, disabled, onInsertRequestApplied]);

  useEffect(() => {
    const offset = pendingFocusOffsetRef.current;
    if (offset === null) return;
    pendingFocusOffsetRef.current = null;
    if (disabled) return;
    editorRef.current?.focusAtOffset(offset);
  }, [input, focusTick, disabled]);

  useEffect(() => {
    onSpecTokensChange?.(extractSpecRelativePaths(input));
    onTaskTokensChange?.(extractTaskRelativePaths(input));
  }, [input, onSpecTokensChange, onTaskTokensChange]);

  const busy = disabled || sending || enablingWorktree;
  busyRef.current = busy;

  // Если композер заблокировался, пока в нём был фокус (отправка, идущая генерация
  // или потеря соединения), браузер может потерять фокус вместе с contenteditable:
  // переводим его в ленту, чтобы можно было прокручивать историю с клавиатуры.
  useEffect(() => {
    if (!busy) return;
    const active = document.activeElement;
    const focusInside = Boolean(
      formRef.current && active && formRef.current.contains(active),
    );
    if (!focusInside && !composerFocusedRef.current) return;
    composerFocusedRef.current = false;
    document
      .querySelector<HTMLElement>('[data-chat-scroll="true"]')
      ?.focus({ preventScroll: true });
  }, [busy]);

  const worktreeToggle = resolveWorktreeToggle({
    worktree,
    sessionStarted,
    busy,
    canEnable: Boolean(onEnableWorktree),
    worktreeDisabled,
  });
  const worktreeActive = worktreeToggle.active;
  const worktreeState = worktreeToggle.state;
  const handleWorktreeToggle = () => {
    if (worktreeToggle.action === 'disable') {
      onDisableWorktree?.();
    } else if (worktreeToggle.action === 'enable') {
      onEnableWorktree?.();
    }
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || busy) return;
    setSendError(null);
    setSending(true);
    try {
      await onSend(trimmed);
      applyInput('');
    } catch (error) {
      setSendError(error instanceof Error ? error.message : 'Не удалось отправить сообщение');
    } finally {
      setSending(false);
    }
  };

  const handleEditorKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Tab' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const specPicker = document.querySelector<HTMLElement>(
        '[data-spec-picker="true"]',
      );
      if (specPicker) {
        e.preventDefault();
        e.stopPropagation();
        specPicker.focus({ preventScroll: true });
      }
      return;
    }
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
      void submit();
    }
  };

  const canSend = Boolean(input.trim()) && !busy;

  return (
    <form
      ref={formRef}
      className={
        docked
          ? 'flex h-full min-h-0 flex-col overflow-hidden border-t border-black/40 bg-[#2b2d30] px-4 py-3'
          : 'shrink-0 border-t border-black/40 bg-[#2b2d30] px-4 py-3'
      }
      onFocusCapture={() => {
        composerFocusedRef.current = true;
      }}
      onBlurCapture={() => {
        if (!busyRef.current) composerFocusedRef.current = false;
      }}
      onSubmit={submit}
    >
      <div
        className={`mx-auto w-full ${docked ? 'flex min-h-0 flex-1 flex-col justify-end' : ''} ${
          fullWidth ? 'max-w-none' : 'max-w-3xl'
        }`}
      >
        {sendError && (
          <div className="mb-2 shrink-0 rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-1.5 text-xs text-red-300">
            {sendError}
          </div>
        )}
        {worktreeError && (
          <div
            data-session-worktree-error="true"
            className="mb-2 shrink-0 rounded-lg border border-red-500/40 bg-red-950/40 px-3 py-1.5 text-xs text-red-300"
          >
            {worktreeError}
          </div>
        )}
        <div className="flex shrink-0 items-end gap-3">
          <div
            data-session-composer-box="true"
            className={`flex min-w-0 flex-1 flex-col gap-1.5 rounded-xl border border-slate-700 bg-[#1e1f22] px-3.5 py-2.5 transition focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-500/20 ${
              busy ? 'opacity-60' : ''
            }`}
          >
            <SpecTokenInput
              ref={editorRef}
              value={input}
              onChange={applyInput}
              onKeyDown={handleEditorKeyDown}
              disabled={busy}
              placeholder="Сообщение для AI-сессии…"
            />
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={safeMode}
            aria-label="Безопасный режим"
            title={
              safeMode
                ? `Безопасный режим включён: каждое действие harness выполняется только после вашего подтверждения (Enter — разрешить, Backspace — отклонить). Переключить: ${SESSION_SAFE_MODE_SHORTCUT}`
                : `Включить безопасный режим: действия harness будут выполняться только после вашего подтверждения. Переключить: ${SESSION_SAFE_MODE_SHORTCUT}`
            }
            onClick={onToggleSafeMode}
            disabled={!onToggleSafeMode}
            className={`relative mb-0.5 flex h-10 shrink-0 items-center gap-2 rounded-xl border px-2.5 transition disabled:cursor-default disabled:opacity-60 ${
              safeMode
                ? 'border-emerald-500/50 bg-emerald-600/20 text-emerald-300'
                : 'border-slate-700 bg-[#1e1f22] text-slate-400 hover:border-slate-600 hover:text-slate-200'
            }`}
          >
            <ShieldCheck size={15} className="shrink-0" />
            <span
              className={`relative inline-flex h-3.5 w-6 shrink-0 items-center rounded-full transition-colors ${
                safeMode ? 'bg-emerald-500' : 'bg-slate-600'
              }`}
            >
              <span
                className={`absolute h-2.5 w-2.5 rounded-full bg-white shadow transition-transform ${
                  safeMode ? 'translate-x-[13px]' : 'translate-x-[3px]'
                }`}
              />
            </span>
            <kbd
              aria-hidden="true"
              className={`pointer-events-none absolute bottom-full left-1/2 z-30 mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-md border border-slate-600 bg-[#1e1f22] px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none text-slate-100 shadow-lg transition-opacity duration-100 ${
                showAltShortcut ? 'opacity-100' : 'opacity-0'
              }`}
            >
              {SESSION_SAFE_MODE_SHORTCUT}
            </kbd>
          </button>
          <button
            type="button"
            role="switch"
            aria-checked={roMode}
            aria-label="Режим только чтения (RO)"
            data-session-ro-mode-toggle={roMode ? 'true' : 'false'}
            title={
              roMode
                ? 'Режим только чтения (RO) включён: harness только читает и ищет в проекте, не изменяет файлы и не запускает команды. Применяется со следующего прогона.'
                : 'Включить режим только чтения (RO): harness будет только читать и искать в проекте, не изменяя файлы и не запуская команды. Применяется со следующего прогона.'
            }
            onClick={onToggleRoMode}
            disabled={!onToggleRoMode}
            className={`relative mb-0.5 flex h-10 shrink-0 items-center gap-2 rounded-xl border px-2.5 transition disabled:cursor-default disabled:opacity-60 ${
              roMode
                ? 'border-sky-500/50 bg-sky-600/20 text-sky-200'
                : 'border-slate-700 bg-[#1e1f22] text-slate-400 hover:border-sky-500/50 hover:text-sky-200'
            }`}
          >
            <Eye size={15} className="shrink-0" />
            <span
              className={`relative inline-flex h-3.5 w-6 shrink-0 items-center rounded-full transition-colors ${
                roMode ? 'bg-sky-500' : 'bg-slate-600'
              }`}
            >
              <span
                className={`absolute h-2.5 w-2.5 rounded-full bg-white shadow transition-transform ${
                  roMode ? 'translate-x-[13px]' : 'translate-x-[3px]'
                }`}
              />
            </span>
          </button>
          <button
            type="button"
            role="switch"
            aria-checked={worktreeActive}
            aria-label="Отдельная ветка (worktree)"
            data-session-worktree-toggle={worktreeState}
            data-session-worktree-action={worktreeToggle.action ?? undefined}
            data-session-worktree-busy={enablingWorktree ? 'true' : undefined}
            title={`${worktreeToggle.title} Переключить: ${SESSION_WORKTREE_SHORTCUT}`}
            onClick={handleWorktreeToggle}
            disabled={!worktreeToggle.clickable}
            className={`relative mb-0.5 flex h-10 shrink-0 items-center gap-2 rounded-xl border px-2.5 transition disabled:cursor-default disabled:opacity-60 ${
              worktreeActive
                ? 'border-violet-500/50 bg-violet-600/20 text-violet-200'
                : worktree
                  ? 'border-slate-700 bg-[#1e1f22] text-slate-500'
                  : 'border-slate-700 bg-[#1e1f22] text-slate-400 hover:border-violet-500/50 hover:text-violet-200'
            }`}
          >
            {enablingWorktree ? (
              <Loader2 size={15} className="shrink-0 animate-spin" />
            ) : (
              <GitBranch size={15} className="shrink-0" />
            )}
            <span
              className={`relative inline-flex h-3.5 w-6 shrink-0 items-center rounded-full transition-colors ${
                worktreeActive ? 'bg-violet-500' : 'bg-slate-600'
              }`}
            >
              <span
                className={`absolute h-2.5 w-2.5 rounded-full bg-white shadow transition-transform ${
                  worktreeActive ? 'translate-x-[13px]' : 'translate-x-[3px]'
                }`}
              />
            </span>
            <span className="whitespace-nowrap text-[11px] font-medium">Ветка</span>
            <kbd
              aria-hidden="true"
              className={`pointer-events-none absolute bottom-full left-1/2 z-30 mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-md border border-slate-600 bg-[#1e1f22] px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none text-slate-100 shadow-lg transition-opacity duration-100 ${
                showAltShortcut ? 'opacity-100' : 'opacity-0'
              }`}
            >
              {SESSION_WORKTREE_SHORTCUT}
            </kbd>
          </button>
          <ContextUsageBadge usage={contextUsage} />
          <button
            type="submit"
            disabled={!canSend}
            aria-label={
              enablingWorktree
                ? worktreeActive
                  ? 'Отключаем отдельную ветку (worktree)…'
                  : 'Создаём отдельную ветку (worktree)…'
                : busy
                  ? 'Отправка…'
                  : 'Отправить сообщение'
            }
            title={
              enablingWorktree
                ? 'Дождитесь завершения операции с отдельной веткой (worktree)'
                : busy
                  ? 'Идёт отправка или генерация ответа'
                  : 'Отправить (Enter)'
            }
            className="mb-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-blue-600 text-white shadow-md shadow-blue-900/40 transition hover:bg-blue-500 active:scale-95 disabled:cursor-default disabled:bg-slate-600 disabled:shadow-none"
          >
            {busy ? <Loader2 size={17} className="animate-spin" /> : <Send size={17} />}
          </button>
        </div>
      </div>
    </form>
  );
}
