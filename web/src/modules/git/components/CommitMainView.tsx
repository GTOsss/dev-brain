import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  GitBranch,
  GitCommitHorizontal,
  History,
  Loader2,
  RefreshCw,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import { useProjectsStore } from '@/modules/projects/store';
import type { ProjectGitChangeEntry } from '@/shared/types';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { useGitCommitStore } from '@/modules/git/store';
import { CommitDiffViewer } from '@/modules/git/components/CommitDiffViewer';
import {
  COMMIT_MESSAGE_GENERATE_SHORTCUT,
  isGenerateCommitMessageShortcut,
} from '@/shared/ui/shortcuts';

const ROLLBACK_PREVIEW_LIMIT = 8;
const EMPTY_ENTRIES: ProjectGitChangeEntry[] = [];

export function CommitMainView() {
  const {
    projectId,
    status,
    statusLoading,
    statusError,
    checked,
    message,
    amend,
    committing,
    rollingBack,
    staging,
    generatingMessage,
    actionError,
    notice,
    ensureProject,
    loadStatus,
    setMessage,
    setAmend,
    generateMessage,
    commit,
    rollback,
    initRepository,
    clearNotice,
    clearActionError,
  } = useGitCommitStore();

  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const closeCommitPanel = useWorkspaceStore((s) => s.closeCommitPanel);

  const [confirmRollback, setConfirmRollback] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [commitMenuOpen, setCommitMenuOpen] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const historyRef = useRef<HTMLDivElement | null>(null);
  const commitMenuRef = useRef<HTMLDivElement | null>(null);

  const entries = status?.entries ?? EMPTY_ENTRIES;
  const busy = committing || rollingBack || staging || generatingMessage;

  const selectedPaths = useMemo(
    () => entries.filter((entry) => checked[entry.path]).map((entry) => entry.path),
    [entries, checked],
  );
  const checkedCount = selectedPaths.length;

  const recentMessages = useMemo(
    () => Array.from(new Set(status?.recentMessages ?? [])),
    [status?.recentMessages],
  );

  const canCommit =
    Boolean(status?.isGitRepository) &&
    !busy &&
    message.trim().length > 0 &&
    (checkedCount > 0 || amend);
  const canRollback = checkedCount > 0 && !busy;

  useEffect(() => {
    if (activeProjectId) ensureProject(activeProjectId);
  }, [activeProjectId, ensureProject]);

  useEffect(() => {
    if (!projectId) return;
    const refreshSilently = () => {
      if (document.visibilityState !== 'visible') return;
      const current = useGitCommitStore.getState();
      if (
        !current.open ||
        current.committing ||
        current.rollingBack ||
        current.generatingMessage ||
        current.statusLoading ||
        current.statusRefreshing
      ) {
        return;
      }
      void current.loadStatus({ silent: true });
    };
    const intervalId = window.setInterval(refreshSilently, 4000);
    window.addEventListener('focus', refreshSilently);
    document.addEventListener('visibilitychange', refreshSilently);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', refreshSilently);
      document.removeEventListener('visibilitychange', refreshSilently);
    };
  }, [projectId]);

  useEffect(() => {
    if (!notice) return;
    const timerId = window.setTimeout(() => clearNotice(), 8000);
    return () => window.clearTimeout(timerId);
  }, [notice, clearNotice]);

  useEffect(() => {
    if (!historyOpen && !commitMenuOpen) return;
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (historyOpen && !historyRef.current?.contains(target)) {
        setHistoryOpen(false);
      }
      if (commitMenuOpen && !commitMenuRef.current?.contains(target)) {
        setCommitMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    return () => document.removeEventListener('mousedown', handleMouseDown);
  }, [historyOpen, commitMenuOpen]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isGenerateCommitMessageShortcut(event)) {
        if (confirmRollback || historyOpen || commitMenuOpen) return;
        event.preventDefault();
        if (event.repeat) return;
        const current = useGitCommitStore.getState();
        if (
          current.committing ||
          current.rollingBack ||
          current.staging ||
          current.generatingMessage
        ) {
          return;
        }
        void current.generateMessage();
        return;
      }

      if (event.key === 'Escape') {
        if (confirmRollback) {
          event.preventDefault();
          setConfirmRollback(false);
          return;
        }
        if (historyOpen) {
          event.preventDefault();
          setHistoryOpen(false);
          return;
        }
        if (commitMenuOpen) {
          event.preventDefault();
          setCommitMenuOpen(false);
          return;
        }
        const target = event.target as HTMLElement | null;
        if (target?.closest('[data-commit-message="true"]')) {
          event.preventDefault();
          event.stopPropagation();
          document
            .querySelector<HTMLElement>('[data-commit-file-list="true"]')
            ?.focus({ preventScroll: true });
          return;
        }
        const current = useGitCommitStore.getState();
        if (current.committing || current.rollingBack || current.generatingMessage) return;
        event.preventDefault();
        closeCommitPanel();
        return;
      }

      if (event.key === 'F5' && !confirmRollback) {
        event.preventDefault();
        const current = useGitCommitStore.getState();
        if (!current.committing && !current.rollingBack && !current.generatingMessage) {
          void current.loadStatus();
        }
        return;
      }

      if (
        event.key === 'Enter' &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        if (confirmRollback) return;
        const current = useGitCommitStore.getState();
        if (current.committing || current.rollingBack || current.generatingMessage) return;
        void current.commit({ push: false });
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [confirmRollback, historyOpen, commitMenuOpen, closeCommitPanel]);

  const rollbackPreview = useMemo(
    () => selectedPaths.slice(0, ROLLBACK_PREVIEW_LIMIT),
    [selectedPaths],
  );

  if (statusLoading && !status) {
    return (
      <div className="flex h-full min-w-0 flex-col items-center justify-center gap-2 bg-[#1e1f22] text-sm text-slate-500">
        <Loader2 size={16} className="animate-spin" />
        Загрузка состояния Git…
      </div>
    );
  }

  if (statusError && !status) {
    return (
      <div className="flex h-full min-w-0 items-center justify-center bg-[#1e1f22] p-6">
        <div className="max-w-md rounded-xl border border-red-500/30 bg-red-950/20 p-5 text-center">
          <AlertCircle size={24} className="mx-auto mb-2 text-red-400" />
          <div className="break-words text-sm text-red-200">{statusError}</div>
          <button
            type="button"
            onClick={() => void loadStatus()}
            className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-red-600/80 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-red-500"
          >
            <RefreshCw size={13} />
            Повторить
          </button>
        </div>
      </div>
    );
  }

  if (status && !status.isGitRepository) {
    return (
      <div className="flex h-full min-w-0 items-center justify-center overflow-y-auto bg-[#1e1f22] p-6">
        <div className="w-full max-w-md rounded-xl border border-slate-700/70 bg-[#2b2d30] p-6 text-center">
          <GitBranch size={26} className="mx-auto mb-3 text-slate-500" />
          <div className="text-base font-medium text-slate-100">
            Проект не является Git-репозиторием
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
            Инициализируйте Git в папке проекта, чтобы отслеживать изменения и
            создавать коммиты.
          </p>
          {statusError && (
            <div className="mt-3 rounded-md border border-red-500/40 bg-red-950/40 px-3 py-1.5 text-left text-xs text-red-300">
              {statusError}
            </div>
          )}
          <button
            type="button"
            onClick={() => void initRepository()}
            disabled={statusLoading}
            className="mt-4 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-500 disabled:cursor-default disabled:opacity-50"
          >
            {statusLoading ? (
              <Loader2 size={15} className="animate-spin" />
            ) : (
              <GitCommitHorizontal size={15} />
            )}
            Инициализировать Git
          </button>
          <p className="mt-2 text-[11px] text-slate-500">
            В корне проекта будет выполнена команда <span className="font-mono">git init</span>.
          </p>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="flex h-full min-w-0 flex-col bg-[#1e1f22]">
        {statusError && status && (
          <div className="flex shrink-0 items-center gap-2 border-b border-red-500/20 bg-red-950/25 px-3 py-1.5 text-xs text-red-300">
            <AlertCircle size={13} className="shrink-0 text-red-400" />
            Не удалось обновить статус Git: {statusError}
          </div>
        )}

        <CommitDiffViewer />

        <div className="shrink-0 border-t border-black/40 bg-[#2b2d30] p-3">
          {notice && (
            <div
              className={`mb-2 flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-xs ${
                notice.type === 'warning'
                  ? 'border-amber-500/40 bg-amber-950/30 text-amber-200'
                  : 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200'
              }`}
            >
              <span className="min-w-0 flex-1 break-words">{notice.text}</span>
              <button
                type="button"
                title="Скрыть"
                aria-label="Скрыть уведомление"
                onClick={() => clearNotice()}
                className="shrink-0 rounded p-0.5 opacity-70 transition hover:bg-white/10 hover:opacity-100"
              >
                <X size={12} />
              </button>
            </div>
          )}

          {actionError && (
            <div className="mb-2 flex items-start gap-2 rounded-md border border-red-500/40 bg-red-950/40 px-2.5 py-1.5 text-xs text-red-300">
              <AlertCircle size={13} className="mt-0.5 shrink-0 text-red-400" />
              <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                {actionError}
              </span>
              <button
                type="button"
                title="Скрыть"
                aria-label="Скрыть ошибку"
                onClick={() => clearActionError()}
                className="shrink-0 rounded p-0.5 opacity-70 transition hover:bg-white/10 hover:opacity-100"
              >
                <X size={12} />
              </button>
            </div>
          )}

          <div className="relative">
            <textarea
              ref={textareaRef}
              data-commit-message="true"
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder="Сообщение коммита…"
              rows={3}
              disabled={busy}
              className="max-h-[220px] min-h-[88px] w-full resize-y rounded-lg border border-slate-700 bg-[#1e1f22] px-3 py-2 pr-16 text-sm leading-6 text-slate-200 outline-none transition placeholder:text-slate-500 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 disabled:cursor-default disabled:opacity-60"
            />

            <div className="absolute right-1.5 top-1.5 flex items-center gap-0.5">
              <button
                type="button"
                title={`Сгенерировать сообщение коммита (${COMMIT_MESSAGE_GENERATE_SHORTCUT})`}
                aria-label="Сгенерировать сообщение коммита"
                disabled={busy}
                onClick={() => {
                  setHistoryOpen(false);
                  void generateMessage();
                }}
                className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white disabled:cursor-default disabled:opacity-40"
              >
                {generatingMessage ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Sparkles size={14} />
                )}
              </button>

              <div ref={historyRef} className="relative">
                <button
                  type="button"
                  title="История сообщений коммита"
                  aria-label="История сообщений коммита"
                  aria-expanded={historyOpen}
                  disabled={busy}
                  onClick={() => {
                    setHistoryOpen((open) => !open);
                    setCommitMenuOpen(false);
                  }}
                  className={`rounded p-1 transition disabled:cursor-default disabled:opacity-40 ${
                    historyOpen
                      ? 'bg-blue-600/20 text-blue-300'
                      : 'text-slate-400 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <History size={14} />
                </button>

                {historyOpen && (
                  <div className="absolute right-0 top-full z-30 mt-1 max-h-64 w-80 overflow-y-auto rounded-lg border border-slate-700 bg-[#2b2d30] p-1 shadow-2xl">
                    <div className="px-2 pb-1 pt-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      Последние сообщения
                    </div>
                    {recentMessages.length === 0 ? (
                      <div className="px-2 py-1.5 text-xs text-slate-500">
                        История сообщений пуста
                      </div>
                    ) : (
                      <div className="flex flex-col gap-0.5">
                        {recentMessages.map((recent) => (
                          <button
                            key={recent}
                            type="button"
                            title={recent}
                            onClick={() => {
                              setMessage(recent);
                              setHistoryOpen(false);
                              textareaRef.current?.focus({ preventScroll: true });
                            }}
                            className="w-full truncate rounded px-2 py-1.5 text-left text-xs text-slate-300 transition hover:bg-white/10 hover:text-white"
                          >
                            {recent}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
            <label
              title="Заменить последний коммит, включив в него выбранные изменения"
              className={`flex select-none items-center gap-1.5 text-xs text-slate-400 ${
                busy ? 'cursor-default opacity-60' : 'cursor-pointer hover:text-slate-200'
              }`}
            >
              <input
                type="checkbox"
                checked={amend}
                disabled={busy}
                onChange={(event) => setAmend(event.target.checked)}
                className="h-3.5 w-3.5 accent-blue-600"
              />
              Amend
            </label>

            <span className="hidden text-[11px] text-slate-500 lg:inline">
              Ctrl+Enter — закоммитить, Esc — к списку файлов
            </span>

            <div className="ml-auto flex items-center gap-2">
              <button
                type="button"
                disabled={!canRollback}
                title="Откатить выбранные изменения (Rollback)"
                onClick={() => {
                  if (!canRollback) return;
                  setCommitMenuOpen(false);
                  setConfirmRollback(true);
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-700 bg-[#1e1f22] px-3 text-xs font-medium text-slate-300 transition hover:border-red-500/50 hover:bg-red-950/30 hover:text-red-200 disabled:cursor-default disabled:opacity-40 disabled:hover:border-slate-700 disabled:hover:bg-[#1e1f22] disabled:hover:text-slate-300"
              >
                {rollingBack ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Undo2 size={13} />
                )}
                Откатить
              </button>

              <div ref={commitMenuRef} className="relative flex">
                <button
                  type="button"
                  disabled={!canCommit}
                  title="Закоммитить выбранные изменения (Ctrl+Enter)"
                  onClick={() => void commit({ push: false })}
                  className="inline-flex h-8 items-center gap-1.5 rounded-l-md bg-blue-600 px-3 text-xs font-semibold text-white transition hover:bg-blue-500 disabled:cursor-default disabled:bg-slate-600"
                >
                  {committing ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <GitCommitHorizontal size={14} />
                  )}
                  Закоммитить
                </button>
                <button
                  type="button"
                  disabled={!canCommit || busy}
                  title="Дополнительные действия"
                  aria-label="Дополнительные действия коммита"
                  aria-expanded={commitMenuOpen}
                  onClick={() => {
                    setCommitMenuOpen((open) => !open);
                    setHistoryOpen(false);
                  }}
                  className="inline-flex h-8 items-center justify-center rounded-r-md border-l border-blue-700/60 bg-blue-600 px-1.5 text-white transition hover:bg-blue-500 disabled:cursor-default disabled:bg-slate-600"
                >
                  <ChevronDown size={13} />
                </button>

                {commitMenuOpen && (
                  <div className="absolute bottom-full right-0 z-30 mb-1 w-64 rounded-lg border border-slate-700 bg-[#2b2d30] p-1 shadow-2xl">
                    <button
                      type="button"
                      disabled={!status?.upstream}
                      title={
                        status?.upstream
                          ? `Закоммитить и выполнить push в ${status.upstream}`
                          : 'Не настроен upstream для текущей ветки'
                      }
                      onClick={() => {
                        setCommitMenuOpen(false);
                        void commit({ push: true });
                      }}
                      className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-slate-300 transition hover:bg-white/10 hover:text-white disabled:cursor-default disabled:text-slate-500 disabled:hover:bg-transparent"
                    >
                      <GitBranch size={13} className="shrink-0" />
                      Закоммитить и отправить (push)
                    </button>
                    {!status?.upstream && (
                      <div className="px-2 pb-1 text-[10px] leading-relaxed text-slate-500">
                        Сначала настройте upstream для ветки: git push -u origin{' '}
                        {status?.branch ?? 'branch'}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {confirmRollback && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={(event) => {
            if (event.target === event.currentTarget) setConfirmRollback(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Откат изменений"
            className="w-full max-w-md rounded-xl border border-slate-700 bg-[#2b2d30] p-4 shadow-2xl"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <AlertCircle size={16} className="shrink-0 text-red-400" />
              Откатить выбранные изменения?
            </div>
            <p className="mt-2 text-xs leading-relaxed text-slate-400">
              Локальные изменения в выбранных файлах будут потеряны без возможности
              восстановления. Новые (неотслеживаемые) файлы будут удалены с диска.
            </p>
            <ul className="mt-3 max-h-40 overflow-y-auto rounded-md border border-slate-700/70 bg-[#1e1f22] p-1.5 font-mono text-[11px] text-slate-300">
              {rollbackPreview.map((path) => (
                <li key={path} className="truncate px-1 py-0.5" title={path}>
                  {path}
                </li>
              ))}
              {selectedPaths.length > rollbackPreview.length && (
                <li className="px-1 py-0.5 text-slate-500">
                  …и ещё {selectedPaths.length - rollbackPreview.length}
                </li>
              )}
            </ul>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                autoFocus
                onClick={() => setConfirmRollback(false)}
                className="rounded-md border border-slate-700 px-3 py-1.5 text-xs text-slate-300 transition hover:bg-white/5"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmRollback(false);
                  void rollback();
                }}
                className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-red-500"
              >
                Откатить ({selectedPaths.length})
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
