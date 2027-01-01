import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  AlertCircle,
  ChevronDown,
  GitBranch,
  History,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import { useGitHistoryStore, GIT_HISTORY_PAGE_SIZE } from '@/modules/git/historyStore';
import { formatGitCommitDate } from '@/modules/git/historyFormat';
import { useWorkspaceStore } from '@/modules/workspace/store';
import {
  getListNavigationTargetIndex,
  type ListNavigationKey,
} from '@/shared/ui/listKeyboard';
import type { ProjectGitHistoryCommit } from '@/shared/types';

const EMPTY_COMMITS: ProjectGitHistoryCommit[] = [];

export function GitHistoryPanel() {
  const projectId = useGitHistoryStore((s) => s.projectId);
  const history = useGitHistoryStore((s) => s.history);
  const loading = useGitHistoryStore((s) => s.loading);
  const refreshing = useGitHistoryStore((s) => s.refreshing);
  const loadingMore = useGitHistoryStore((s) => s.loadingMore);
  const error = useGitHistoryStore((s) => s.error);
  const selectedHash = useGitHistoryStore((s) => s.selectedHash);
  const loadHistory = useGitHistoryStore((s) => s.loadHistory);
  const loadMore = useGitHistoryStore((s) => s.loadMore);
  const selectCommit = useGitHistoryStore((s) => s.selectCommit);
  const refresh = useGitHistoryStore((s) => s.refresh);
  const clearError = useGitHistoryStore((s) => s.clearError);
  const togglePanel = useWorkspaceStore((s) => s.togglePanel);

  const [listFocused, setListFocused] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());

  const commits = history?.commits ?? EMPTY_COMMITS;
  const selectedIndex = useMemo(
    () => (selectedHash ? commits.findIndex((commit) => commit.hash === selectedHash) : -1),
    [commits, selectedHash],
  );

  const setRowRef = (hash: string, node: HTMLDivElement | null) => {
    if (node) rowRefs.current.set(hash, node);
    else rowRefs.current.delete(hash);
  };

  useEffect(() => {
    if (!selectedHash) return;
    rowRefs.current.get(selectedHash)?.scrollIntoView({ block: 'nearest' });
  }, [selectedHash, commits.length]);

  const handleListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const key = event.key;

    if (key === 'F5') {
      event.preventDefault();
      if (event.repeat) return;
      void refresh();
      return;
    }

    if (key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      togglePanel('history');
      return;
    }

    if (commits.length === 0) return;

    if (
      key === 'ArrowDown' ||
      key === 'ArrowUp' ||
      key === 'PageDown' ||
      key === 'PageUp' ||
      key === 'Home' ||
      key === 'End'
    ) {
      event.preventDefault();
      const referenceRow =
        selectedIndex >= 0
          ? rowRefs.current.get(commits[selectedIndex].hash)
          : rowRefs.current.get(commits[0].hash);
      const nextIndex = getListNavigationTargetIndex({
        key: key as ListNavigationKey,
        currentIndex: selectedIndex,
        itemCount: commits.length,
        container: listRef.current,
        referenceRow,
      });
      const next = commits[nextIndex];
      if (next) selectCommit(next.hash);
      return;
    }

    if (
      (key === 'Enter' || key === ' ') &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey
    ) {
      if ((event.target as HTMLElement).closest('button')) return;
      event.preventDefault();
      if (event.repeat) return;
      if (key === 'Enter') {
        document
          .querySelector<HTMLElement>('[data-git-history-files="true"]')
          ?.focus({ preventScroll: true });
      } else if (selectedHash) {
        void useGitHistoryStore
          .getState()
          .loadCommitFiles({ preserveActivePath: true });
      }
    }
  };

  const branchLabel = history?.isGitRepository && history.branch
    ? history.detached
      ? `detached @ ${history.branch}`
      : history.branch
    : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative flex h-9 shrink-0 items-center gap-1.5 border-b border-black/30 px-2.5">
        <History size={15} className="shrink-0 text-blue-400" />
        <span className="shrink-0 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          История Git
        </span>

        {branchLabel && (
          <span
            title={history?.detached ? `detached HEAD @ ${history.branch}` : `Ветка: ${branchLabel}`}
            className="ml-0.5 inline-flex min-w-0 items-center gap-1 rounded border border-slate-700/80 bg-[#1e1f22] px-1.5 py-0.5 text-[10px] text-slate-300"
          >
            <GitBranch size={10} className="shrink-0 text-slate-500" />
            <span className="max-w-[84px] truncate">{branchLabel}</span>
          </span>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            title="Обновить историю Git (F5)"
            aria-label="Обновить историю Git"
            onClick={() => void refresh()}
            className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            title="Закрыть историю Git (Esc)"
            aria-label="Закрыть историю Git"
            onClick={() => togglePanel('history')}
            className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {error && history && (
        <div className="flex shrink-0 items-start gap-1.5 border-b border-red-500/20 bg-red-950/25 px-2.5 py-1.5 text-[11px] text-red-300">
          <AlertCircle size={12} className="mt-0.5 shrink-0 text-red-400" />
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <button
            type="button"
            title="Скрыть"
            aria-label="Скрыть ошибку"
            onClick={() => clearError()}
            className="shrink-0 rounded p-0.5 opacity-70 transition hover:bg-white/10 hover:opacity-100"
          >
            <X size={11} />
          </button>
        </div>
      )}

      {!projectId ? (
        <div className="px-3 py-3 text-xs leading-relaxed text-slate-400">
          Сначала откройте проект в панели «Проект» (Alt+1).
        </div>
      ) : loading && !history ? (
        <div className="flex flex-1 items-center justify-center gap-2 p-4 text-xs text-slate-500">
          <Loader2 size={14} className="animate-spin" />
          Загрузка истории Git…
        </div>
      ) : error && !history ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-center">
          <AlertCircle size={20} className="text-red-400" />
          <div className="break-words text-xs text-red-300">{error}</div>
          <button
            type="button"
            onClick={() => void loadHistory()}
            className="inline-flex items-center gap-1.5 rounded-md bg-red-600/80 px-2.5 py-1.5 text-[11px] font-medium text-white transition hover:bg-red-500"
          >
            <RefreshCw size={12} />
            Повторить
          </button>
        </div>
      ) : history && !history.isGitRepository ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-4 text-center">
          <GitBranch size={22} className="text-slate-500" />
          <div className="text-xs font-medium text-slate-300">
            Проект не является Git-репозиторием
          </div>
          <p className="max-w-[230px] text-[11px] leading-relaxed text-slate-500">
            История коммитов недоступна. Инициализируйте Git в режиме коммита (Ctrl+K),
            чтобы начать отслеживать изменения.
          </p>
        </div>
      ) : history && (!history.hasHead || commits.length === 0) ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-4 text-center">
          <History size={22} className="text-slate-500" />
          <div className="text-xs font-medium text-slate-300">
            В репозитории пока нет коммитов
          </div>
          <p className="max-w-[230px] text-[11px] leading-relaxed text-slate-500">
            Сделайте первый коммит в режиме коммита (Ctrl+K), и он появится здесь.
          </p>
        </div>
      ) : (
        <>
          <div
            ref={listRef}
            data-git-history-list="true"
            role="listbox"
            aria-label="Коммиты Git"
            tabIndex={0}
            onFocus={() => setListFocused(true)}
            onBlur={() => setListFocused(false)}
            onKeyDown={handleListKeyDown}
            className={`min-h-0 flex-1 overflow-y-auto py-1 outline-none ${
              listFocused ? 'ring-1 ring-inset ring-blue-500/40' : ''
            }`}
          >
            {commits.map((commit) => {
              const isSelected = commit.hash === selectedHash;
              const dateLabel = formatGitCommitDate(commit.authorDate);
              return (
                <div
                  key={commit.hash}
                  ref={(node) => setRowRef(commit.hash, node)}
                  data-git-history-commit={commit.hash}
                  role="option"
                  aria-selected={isSelected}
                  title={`${commit.hash}\n${commit.authorName} <${commit.authorEmail}>\n${dateLabel}\n\n${commit.subject}`}
                  onClick={() => {
                    listRef.current?.focus({ preventScroll: true });
                    selectCommit(commit.hash);
                  }}
                  className={`cursor-default select-none border-l-2 px-2.5 py-1.5 transition ${
                    isSelected
                      ? 'border-blue-400 bg-blue-600/25 text-white'
                      : 'border-transparent text-slate-300 hover:bg-white/5'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`font-mono text-[10px] ${
                        isSelected ? 'text-blue-200' : 'text-blue-300/80'
                      }`}
                    >
                      {commit.shortHash}
                    </span>
                    {commit.isMerge && (
                      <span
                        title="Merge-коммит (изменения показаны относительно первого родителя)"
                        className="rounded bg-violet-500/20 px-1 text-[9px] font-medium text-violet-300"
                      >
                        merge
                      </span>
                    )}
                    {commit.refs.length > 0 && (
                      <span
                        className="min-w-0 truncate text-[10px] text-emerald-300/80"
                        title={commit.refs.join(', ')}
                      >
                        {commit.refs[0]}
                      </span>
                    )}
                    <span className="ml-auto shrink-0 text-[10px] tabular-nums text-slate-500">
                      {dateLabel}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate text-xs text-slate-100">
                    {commit.subject || '(без сообщения)'}
                  </div>
                  <div className="mt-0.5 truncate text-[10px] text-slate-500">
                    {commit.authorName}
                  </div>
                </div>
              );
            })}

            {history?.hasMore && (
              <div className="flex justify-center px-2 py-2">
                <button
                  type="button"
                  onClick={() => void loadMore()}
                  disabled={loadingMore}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-[#1e1f22] px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-slate-600 hover:bg-white/5 disabled:cursor-default disabled:opacity-50"
                >
                  {loadingMore ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <ChevronDown size={12} />
                  )}
                  Показать ещё ({GIT_HISTORY_PAGE_SIZE})
                </button>
              </div>
            )}
          </div>

          <div className="flex shrink-0 flex-col gap-0.5 border-t border-black/30 px-2.5 py-1.5 text-[10px] leading-4 text-slate-500">
            <span>↑/↓, PageUp/PageDown — выбор коммита</span>
            <span>Enter — к файлам, Пробел — обновить коммит</span>
            <span>F5 — обновить список, Esc — закрыть</span>
          </div>
        </>
      )}
    </div>
  );
}
