import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  FileDiff,
  GitBranch,
  History,
  Loader2,
  RefreshCw,
  User,
} from 'lucide-react';
import { useProjectsStore } from '@/modules/projects/store';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { useGitHistoryStore } from '@/modules/git/historyStore';
import { GitDiffViewer } from '@/modules/git/components/GitDiffViewer';
import { formatGitCommitDateTime } from '@/modules/git/historyFormat';
import {
  GIT_STATUS_LABELS,
  GIT_STATUS_LETTERS,
  GIT_STATUS_TEXT_CLASS,
} from '@/modules/git/status';
import { FileTypeIcon } from '@/modules/projects/components/FileTypeIcon';
import {
  getListNavigationTargetIndex,
  type ListNavigationKey,
} from '@/shared/ui/listKeyboard';
import { api } from '@/shared/api/client';
import type { ProjectGitCommitDiffContents, ProjectGitCommitFileEntry } from '@/shared/types';

const EMPTY_FILES: ProjectGitCommitFileEntry[] = [];

function fileNameOf(relativePath: string): string {
  const index = relativePath.lastIndexOf('/');
  return index === -1 ? relativePath : relativePath.slice(index + 1);
}

function dirNameOf(relativePath: string): string {
  const index = relativePath.lastIndexOf('/');
  return index === -1 ? '' : relativePath.slice(0, index);
}

export function GitHistoryMainView() {
  const projectId = useGitHistoryStore((s) => s.projectId);
  const history = useGitHistoryStore((s) => s.history);
  const loading = useGitHistoryStore((s) => s.loading);
  const error = useGitHistoryStore((s) => s.error);
  const selectedHash = useGitHistoryStore((s) => s.selectedHash);
  const files = useGitHistoryStore((s) => s.files);
  const filesLoading = useGitHistoryStore((s) => s.filesLoading);
  const filesError = useGitHistoryStore((s) => s.filesError);
  const activePath = useGitHistoryStore((s) => s.activePath);
  const diff = useGitHistoryStore((s) => s.diff);
  const diffLoading = useGitHistoryStore((s) => s.diffLoading);
  const diffError = useGitHistoryStore((s) => s.diffError);
  const ensureProject = useGitHistoryStore((s) => s.ensureProject);
  const refresh = useGitHistoryStore((s) => s.refresh);
  const loadHistory = useGitHistoryStore((s) => s.loadHistory);
  const loadCommitFiles = useGitHistoryStore((s) => s.loadCommitFiles);
  const loadDiff = useGitHistoryStore((s) => s.loadDiff);
  const selectFile = useGitHistoryStore((s) => s.selectFile);

  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const togglePanel = useWorkspaceStore((s) => s.togglePanel);

  const [copiedHash, setCopiedHash] = useState<string | null>(null);
  const [filesFocused, setFilesFocused] = useState(false);
  const filesListRef = useRef<HTMLDivElement | null>(null);
  const fileRowRefs = useRef(new Map<string, HTMLDivElement>());
  const copyTimerRef = useRef<number | null>(null);

  const commits = history?.commits ?? [];
  const selectedCommit = useMemo(
    () =>
      selectedHash
        ? commits.find((commit) => commit.hash === selectedHash) ?? null
        : null,
    [commits, selectedHash],
  );
  const commitFiles = files.length > 0 ? files : EMPTY_FILES;
  const activeFile = activePath
    ? commitFiles.find((file) => file.path === activePath) ?? null
    : null;
  const activeIndex = activePath
    ? commitFiles.findIndex((file) => file.path === activePath)
    : -1;

  useEffect(() => {
    if (activeProjectId) ensureProject(activeProjectId);
  }, [activeProjectId, ensureProject]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  // Тихий опрос обновляет список коммитов (например, новые коммиты из других
  // окон/AI-сессий), не сбрасывая выбранный коммит и его файлы.
  useEffect(() => {
    if (!projectId) return;
    const refreshSilently = () => {
      if (document.visibilityState !== 'visible') return;
      const current = useGitHistoryStore.getState();
      if (
        !current.open ||
        current.loading ||
        current.refreshing ||
        current.loadingMore
      ) {
        return;
      }
      void current.loadHistory({ silent: true });
    };
    const intervalId = window.setInterval(refreshSilently, 5000);
    window.addEventListener('focus', refreshSilently);
    document.addEventListener('visibilitychange', refreshSilently);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', refreshSilently);
      document.removeEventListener('visibilitychange', refreshSilently);
    };
  }, [projectId]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-git-history-list="true"]')) return;
      if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (event.defaultPrevented) return;
        event.preventDefault();
        if (event.repeat) return;
        const list = document.querySelector<HTMLElement>('[data-git-history-list="true"]');
        if (list && !list.contains(document.activeElement)) {
          list.focus({ preventScroll: true });
          return;
        }
        togglePanel('history');
        return;
      }
      if (event.key === 'F5') {
        event.preventDefault();
        if (event.repeat) return;
        void refresh();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [refresh, togglePanel]);

  const loadContents = useCallback(
    (path: string) => {
      const hash = useGitHistoryStore.getState().selectedHash;
      const pid = useGitHistoryStore.getState().projectId;
      if (!pid || !hash) return Promise.reject(new Error('Коммит не выбран'));
      return api<ProjectGitCommitDiffContents>(
        `/projects/${pid}/git-commit-diff-contents?hash=${encodeURIComponent(
          hash,
        )}&path=${encodeURIComponent(path)}`,
      );
    },
    [],
  );

  const handleFilesKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (commitFiles.length === 0) return;
    const key = event.key;
    if (
      key !== 'ArrowDown' &&
      key !== 'ArrowUp' &&
      key !== 'PageDown' &&
      key !== 'PageUp' &&
      key !== 'Home' &&
      key !== 'End'
    ) {
      return;
    }
    event.preventDefault();
    const referenceRow =
      activeIndex >= 0
        ? fileRowRefs.current.get(commitFiles[activeIndex].path)
        : fileRowRefs.current.get(commitFiles[0].path);
    const nextIndex = getListNavigationTargetIndex({
      key: key as ListNavigationKey,
      currentIndex: activeIndex,
      itemCount: commitFiles.length,
      container: filesListRef.current,
      referenceRow,
    });
    const next = commitFiles[nextIndex];
    if (next) selectFile(next.path);
  };

  useEffect(() => {
    if (!activePath) return;
    fileRowRefs.current.get(activePath)?.scrollIntoView({ block: 'nearest' });
  }, [activePath, commitFiles.length]);

  const handleCopyHash = () => {
    if (!selectedCommit) return;
    const clipboard = navigator.clipboard;
    if (!clipboard?.writeText) return;
    void clipboard.writeText(selectedCommit.hash).then(
      () => {
        setCopiedHash(selectedCommit.hash);
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          setCopiedHash(null);
        }, 1800);
      },
      () => undefined,
    );
  };

  if (loading && !history) {
    return (
      <div className="flex h-full min-w-0 flex-col items-center justify-center gap-2 bg-[#1e1f22] text-sm text-slate-500">
        <Loader2 size={16} className="animate-spin" />
        Загрузка истории Git…
      </div>
    );
  }

  if (error && !history) {
    return (
      <div className="flex h-full min-w-0 items-center justify-center bg-[#1e1f22] p-6">
        <div className="max-w-md rounded-xl border border-red-500/30 bg-red-950/20 p-5 text-center">
          <AlertCircle size={24} className="mx-auto mb-2 text-red-400" />
          <div className="break-words text-sm text-red-200">{error}</div>
          <button
            type="button"
            onClick={() => void loadHistory()}
            className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-red-600/80 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-red-500"
          >
            <RefreshCw size={13} />
            Повторить
          </button>
        </div>
      </div>
    );
  }

  if (history && !history.isGitRepository) {
    return (
      <div className="flex h-full min-w-0 items-center justify-center overflow-y-auto bg-[#1e1f22] p-6">
        <div className="w-full max-w-md rounded-xl border border-slate-700/70 bg-[#2b2d30] p-6 text-center">
          <GitBranch size={26} className="mx-auto mb-3 text-slate-500" />
          <div className="text-base font-medium text-slate-100">
            Проект не является Git-репозиторием
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
            История коммитов недоступна. Инициализируйте Git в режиме коммита (Ctrl+K),
            чтобы начать отслеживать изменения.
          </p>
        </div>
      </div>
    );
  }

  if (history && (!history.hasHead || commits.length === 0)) {
    return (
      <div className="flex h-full min-w-0 items-center justify-center overflow-y-auto bg-[#1e1f22] p-6">
        <div className="w-full max-w-md rounded-xl border border-slate-700/70 bg-[#2b2d30] p-6 text-center">
          <History size={26} className="mx-auto mb-3 text-slate-500" />
          <div className="text-base font-medium text-slate-100">
            В репозитории пока нет коммитов
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
            Сделайте первый коммит в режиме коммита (Ctrl+K), и он появится в истории.
          </p>
        </div>
      </div>
    );
  }

  if (!selectedCommit) {
    return (
      <div className="flex h-full min-w-0 items-center justify-center bg-[#1e1f22] p-6">
        <div className="max-w-sm text-center text-xs leading-relaxed text-slate-500">
          Выберите коммит в списке слева, чтобы посмотреть его описание, файлы и diff.
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-w-0 flex-col bg-[#1e1f22]">
      <div className="shrink-0 border-b border-black/40 bg-[#2b2d30] px-4 py-3">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
              <span
                className="inline-flex items-center gap-1 font-mono text-blue-300"
                title={selectedCommit.hash}
              >
                <span data-git-history-selected-hash={selectedCommit.hash}>
                  {selectedCommit.shortHash}
                </span>
                <button
                  type="button"
                  title="Скопировать полный хеш коммита"
                  aria-label="Скопировать полный хеш коммита"
                  onClick={handleCopyHash}
                  className="rounded p-0.5 text-slate-400 transition hover:bg-white/10 hover:text-white"
                >
                  {copiedHash === selectedCommit.hash ? (
                    <Check size={12} className="text-emerald-400" />
                  ) : (
                    <Copy size={12} />
                  )}
                </button>
              </span>
              <span className="font-mono text-[10px] text-slate-600">
                {selectedCommit.hash}
              </span>
              {selectedCommit.isMerge && (
                <span
                  title="Merge-коммит: файлы и diff показаны относительно первого родителя"
                  className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] font-medium text-violet-300"
                >
                  merge
                </span>
              )}
              {selectedCommit.refs.map((ref) => (
                <span
                  key={ref}
                  title={`Ссылка: ${ref}`}
                  className="max-w-[220px] truncate rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300"
                >
                  {ref}
                </span>
              ))}
            </div>

            <div className="mt-1.5 break-words text-sm font-medium text-slate-100">
              {selectedCommit.subject || '(без сообщения)'}
            </div>
            {selectedCommit.body && (
              <pre className="mt-1 whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-slate-400">
                {selectedCommit.body}
              </pre>
            )}

            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
              <span
                className="inline-flex items-center gap-1"
                title={`${selectedCommit.authorName} <${selectedCommit.authorEmail}>`}
              >
                <User size={11} className="shrink-0" />
                {selectedCommit.authorName}
                {selectedCommit.authorEmail && (
                  <span className="text-slate-600">&lt;{selectedCommit.authorEmail}&gt;</span>
                )}
              </span>
              <span title={selectedCommit.authorDate}>
                {formatGitCommitDateTime(selectedCommit.authorDate)}
              </span>
              {selectedCommit.parents.length > 0 && (
                <span title={selectedCommit.parents.join('\n')}>
                  Родители:{' '}
                  <span className="font-mono text-slate-400">
                    {selectedCommit.parents.map((parent) => parent.slice(0, 7)).join(', ')}
                  </span>
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            title="Обновить историю Git (F5)"
            aria-label="Обновить историю Git"
            onClick={() => void refresh()}
            className="shrink-0 rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-72 shrink-0 flex-col border-r border-black/40 bg-[#26282c]">
          <div className="flex h-9 shrink-0 items-center gap-2 border-b border-black/40 bg-[#2b2d30] px-3 text-xs text-slate-400">
            <FileDiff size={14} className="shrink-0 text-blue-400" />
            <span className="font-medium text-slate-300">Изменённые файлы</span>
            {commitFiles.length > 0 && (
              <span className="rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-slate-400">
                {commitFiles.length}
              </span>
            )}
            {filesLoading && <Loader2 size={12} className="ml-auto animate-spin text-slate-500" />}
          </div>

          {filesLoading && commitFiles.length === 0 ? (
            <div className="flex flex-1 items-center justify-center gap-2 p-4 text-xs text-slate-500">
              <Loader2 size={14} className="animate-spin" />
              Загрузка файлов коммита…
            </div>
          ) : filesError ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-center">
              <AlertCircle size={18} className="text-red-400" />
              <div className="break-words text-xs text-red-300">{filesError}</div>
              <button
                type="button"
                onClick={() => void loadCommitFiles()}
                className="inline-flex items-center gap-1.5 rounded-md bg-red-600/80 px-2.5 py-1.5 text-[11px] font-medium text-white transition hover:bg-red-500"
              >
                <RefreshCw size={12} />
                Повторить
              </button>
            </div>
          ) : commitFiles.length === 0 ? (
            <div className="flex flex-1 items-center justify-center p-4 text-center text-xs leading-relaxed text-slate-500">
              {selectedCommit.isMerge
                ? 'Коммит не изменил файлов относительно первого родителя.'
                : 'Коммит не содержит изменений файлов.'}
            </div>
          ) : (
            <div
              ref={filesListRef}
              data-git-history-files="true"
              role="listbox"
              aria-label="Файлы коммита"
              tabIndex={0}
              onFocus={() => setFilesFocused(true)}
              onBlur={() => setFilesFocused(false)}
              onKeyDown={handleFilesKeyDown}
              className={`min-h-0 flex-1 overflow-y-auto py-1 outline-none ${
                filesFocused ? 'ring-1 ring-inset ring-blue-500/40' : ''
              }`}
            >
              {commitFiles.map((file) => {
                const isActive = file.path === activePath;
                const filename = fileNameOf(file.path);
                const dir = dirNameOf(file.path);
                return (
                  <div
                    key={file.path}
                    ref={(node) => {
                      if (node) fileRowRefs.current.set(file.path, node);
                      else fileRowRefs.current.delete(file.path);
                    }}
                    data-git-history-file={file.path}
                    role="option"
                    aria-selected={isActive}
                    title={`${file.oldPath ? `${file.oldPath} → ` : ''}${file.path}\n${
                      GIT_STATUS_LABELS[file.status]
                    }`}
                    onClick={() => {
                      filesListRef.current?.focus({ preventScroll: true });
                      selectFile(file.path);
                    }}
                    className={`flex h-[26px] cursor-default select-none items-center gap-1.5 px-2.5 text-xs transition ${
                      isActive ? 'bg-blue-600/25 text-white' : 'text-slate-300 hover:bg-white/5'
                    }`}
                  >
                    <FileTypeIcon name={filename} type="file" size={14} className="shrink-0" />
                    <span className="min-w-0 flex-1 truncate">
                      {file.oldPath ? (
                        <>
                          <span className="text-slate-500">{file.oldPath}</span>
                          <span className="px-1 text-slate-600">→</span>
                          <span>{file.path}</span>
                        </>
                      ) : (
                        <>
                          <span>{filename}</span>
                          {dir && <span className="ml-1.5 text-[11px] text-slate-500">{dir}</span>}
                        </>
                      )}
                    </span>
                    <span
                      className={`w-3 shrink-0 text-center font-mono text-[11px] font-bold ${
                        GIT_STATUS_TEXT_CLASS[file.status]
                      }`}
                    >
                      {GIT_STATUS_LETTERS[file.status]}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </aside>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <GitDiffViewer
            activePath={activePath}
            entryStatus={activeFile?.status ?? null}
            diff={diff}
            diffLoading={diffLoading}
            diffError={diffError}
            onRetry={() => void loadDiff()}
            loadContents={loadContents}
            resetKey={`${selectedHash ?? ''}:${activePath ?? ''}`}
            emptyPrompt="Выберите файл коммита в списке слева, чтобы посмотреть его diff."
          />
        </div>
      </div>
    </div>
  );
}
