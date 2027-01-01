import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  FileText,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import { api, ApiError } from '@/shared/api/client';
import { useSessionsStore } from '@/modules/sessions';
import { GitDiffViewer, type GitDiffViewerContents } from '@/modules/git/components/GitDiffViewer';
import { MonacoDiffViewer } from '@/modules/editor/components/MonacoDiffViewer';
import {
  GIT_STATUS_LABELS,
  GIT_STATUS_LETTERS,
  GIT_STATUS_TEXT_CLASS,
} from '@/modules/git/status';
import type {
  ProjectGitCommitFiles,
  ProjectGitFileDiff,
  SessionWorktree,
  WorktreeConflictFileDetails,
  WorktreeDiffContents,
  WorktreeMergePreview,
  WorktreePreviewFileEntry,
} from '@/shared/types';

interface WorktreeMergeModalProps {
  sessionId: string;
  projectId: string;
  worktree: SessionWorktree;
  onClose: () => void;
}

type DiffSelection = { kind: 'squash' } | { kind: 'commit'; hash: string };

function formatCommitDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function conflictTypeLabel(type: WorktreeConflictFileDetails['conflictType']): string {
  switch (type) {
    case 'add/add':
      return 'добавлен в обеих';
    case 'modify/delete':
      return 'изменён / удалён';
    case 'delete/modify':
      return 'удалён / изменён';
    case 'binary':
      return 'бинарный';
    default:
      return 'конфликт строк';
  }
}

function ConflictTextPreview({ file }: { file: WorktreeConflictFileDetails }) {
  const text = file.result ?? '';
  const lines = text.split(/\r?\n/);
  return (
    <div className="min-h-0 flex-1 overflow-auto bg-[#1e1f22] font-mono text-[12.5px] leading-5 text-slate-300">
      {lines.map((line, index) => {
        const isMarker =
          /^<{7}(?: |$)/.test(line) || /^={7}(?: |$)/.test(line) || /^>{7}(?: |$)/.test(line);
        const isOurs = /^<{7}(?: |$)/.test(line) || line.startsWith('<<<<<<<');
        return (
          <div
            key={index}
            className={`whitespace-pre px-3 ${
              isOurs
                ? 'bg-sky-500/15 text-sky-200'
                : isMarker
                  ? 'bg-amber-500/15 text-amber-200'
                  : ''
            }`}
          >
            {line === '' ? '\u00A0' : line}
          </div>
        );
      })}
    </div>
  );
}

export function WorktreeMergeModal({
  sessionId,
  projectId,
  worktree,
  onClose,
}: WorktreeMergeModalProps) {
  const mergeWorktree = useSessionsStore((s) => s.mergeWorktree);
  const loadWorktreeConflict = useSessionsStore((s) => s.loadWorktreeConflict);
  const storeMerging = useSessionsStore((s) =>
    Boolean(s.mergingWorktreeBySession[sessionId]),
  );
  const storeMergeError = useSessionsStore((s) =>
    s.actionError &&
    s.actionError.scope === 'merge' &&
    s.actionError.sessionId === sessionId
      ? s.actionError
      : null,
  );

  const [preview, setPreview] = useState<WorktreeMergePreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(true);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewSeqRef = useRef(0);

  const [selection, setSelection] = useState<DiffSelection | null>(null);
  const [files, setFiles] = useState<WorktreePreviewFileEntry[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [diff, setDiff] = useState<ProjectGitFileDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [diffNonce, setDiffNonce] = useState(0);
  const diffSeqRef = useRef(0);
  const filesSeqRef = useRef(0);

  const [conflictActivePath, setConflictActivePath] = useState<string | null>(null);
  const [conflictFile, setConflictFile] = useState<WorktreeConflictFileDetails | null>(null);
  const [conflictLoading, setConflictLoading] = useState(false);
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [conflictMonaco, setConflictMonaco] = useState(false);
  const conflictSeqRef = useRef(0);

  const [merging, setMerging] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [mergeErrorCode, setMergeErrorCode] = useState<string | null>(null);
  const [mergeSuccess, setMergeSuccess] = useState(false);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const mergeInFlightRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const busyRef = useRef(false);
  onCloseRef.current = onClose;

  const loadPreview = useCallback(async () => {
    const requestId = ++previewSeqRef.current;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const result = await api<WorktreeMergePreview>(
        `/sessions/${sessionId}/worktree/merge-preview`,
      );
      if (requestId !== previewSeqRef.current) return;
      setPreview(result);
      setPreviewLoading(false);
      setSelection({ kind: 'squash' });
      setConflictActivePath((current) =>
        current && result.conflicts.includes(current) ? current : result.conflicts[0] ?? null,
      );
    } catch (error) {
      if (requestId !== previewSeqRef.current) return;
      setPreviewLoading(false);
      setPreviewError(
        error instanceof Error ? error.message : 'Не удалось получить предпросмотр мержа',
      );
    }
  }, [sessionId]);

  useEffect(() => {
    void loadPreview();
    return () => {
      previewSeqRef.current += 1;
    };
  }, [loadPreview, worktree.branch]);

  // Загрузка списка файлов выбранного коммита / будущего squash-коммита.
  useEffect(() => {
    filesSeqRef.current += 1;
    diffSeqRef.current += 1;
    const requestId = filesSeqRef.current;
    setDiff(null);
    setDiffError(null);
    setDiffLoading(false);
    if (!selection) {
      setFiles([]);
      setActivePath(null);
      return;
    }
    if (selection.kind === 'squash') {
      const squashFiles = preview?.squashFiles ?? [];
      setFiles(squashFiles);
      setFilesLoading(false);
      setFilesError(null);
      setActivePath(squashFiles[0]?.path ?? null);
      return;
    }
    const hash = selection.hash;
    setFiles([]);
    setFilesLoading(true);
    setFilesError(null);
    setActivePath(null);
    api<ProjectGitCommitFiles>(
      `/projects/${projectId}/git-commit-files?hash=${encodeURIComponent(hash)}`,
    )
      .then((result) => {
        if (requestId !== filesSeqRef.current) return;
        setFiles(result.files);
        setFilesLoading(false);
        setActivePath(result.files[0]?.path ?? null);
      })
      .catch((error) => {
        if (requestId !== filesSeqRef.current) return;
        setFilesLoading(false);
        setFilesError(
          error instanceof Error ? error.message : 'Не удалось загрузить файлы коммита',
        );
      });
  }, [selection, preview, projectId]);

  // Загрузка diff выбранного файла.
  useEffect(() => {
    const requestId = ++diffSeqRef.current;
    if (!selection || !activePath) {
      setDiff(null);
      setDiffLoading(false);
      setDiffError(null);
      return;
    }
    setDiffLoading(true);
    setDiffError(null);
    setDiff(null);
    const pathParam = encodeURIComponent(activePath);
    const request =
      selection.kind === 'commit'
        ? api<ProjectGitFileDiff>(
            `/projects/${projectId}/git-commit-diff?hash=${encodeURIComponent(
              selection.hash,
            )}&path=${pathParam}`,
          )
        : api<ProjectGitFileDiff>(
            `/sessions/${sessionId}/worktree/diff/file?path=${pathParam}`,
          );
    request
      .then((result) => {
        if (requestId !== diffSeqRef.current) return;
        setDiff(result);
        setDiffLoading(false);
      })
      .catch((error) => {
        if (requestId !== diffSeqRef.current) return;
        setDiffLoading(false);
        setDiffError(
          error instanceof Error ? error.message : 'Не удалось загрузить изменения файла',
        );
      });
  }, [selection, activePath, projectId, sessionId, diffNonce]);

  const loadContents = useCallback(
    async (path: string): Promise<GitDiffViewerContents> => {
      if (!selection) throw new Error('Не выбран коммит');
      const pathParam = encodeURIComponent(path);
      if (selection.kind === 'commit') {
        return api<GitDiffViewerContents>(
          `/projects/${projectId}/git-commit-diff-contents?hash=${encodeURIComponent(
            selection.hash,
          )}&path=${pathParam}`,
        );
      }
      const contents = await api<WorktreeDiffContents>(
        `/sessions/${sessionId}/worktree/diff/file/contents?path=${pathParam}`,
      );
      return {
        oldContent: contents.oldContent,
        newContent: contents.newContent,
        binary: contents.binary,
        truncated: contents.truncated,
        notice: contents.notice,
      };
    },
    [selection, projectId, sessionId],
  );

  // Загрузка данных конфликтного файла для просмотра.
  useEffect(() => {
    const requestId = ++conflictSeqRef.current;
    setConflictMonaco(false);
    if (!preview?.hasConflicts || !conflictActivePath) {
      setConflictFile(null);
      setConflictLoading(false);
      setConflictError(null);
      return;
    }
    setConflictLoading(true);
    setConflictError(null);
    setConflictFile(null);
    api<WorktreeConflictFileDetails>(
      `/sessions/${sessionId}/worktree/merge-preview/file?path=${encodeURIComponent(
        conflictActivePath,
      )}`,
    )
      .then((result) => {
        if (requestId !== conflictSeqRef.current) return;
        setConflictFile(result);
        setConflictLoading(false);
      })
      .catch((error) => {
        if (requestId !== conflictSeqRef.current) return;
        setConflictLoading(false);
        setConflictError(
          error instanceof Error ? error.message : 'Не удалось загрузить файл конфликта',
        );
      });
  }, [preview?.hasConflicts, conflictActivePath, sessionId, preview?.currentHead]);

  const resetKey = useMemo(() => {
    if (!selection || !activePath) return '';
    return selection.kind === 'commit'
      ? `commit:${selection.hash}:${activePath}`
      : `squash:${sessionId}:${activePath}:${preview?.currentHead ?? ''}`;
  }, [selection, activePath, sessionId, preview?.currentHead]);

  const openResolution = useCallback(() => {
    if (busyRef.current) return;
    void loadWorktreeConflict(sessionId).catch(() => undefined);
    onClose();
  }, [loadWorktreeConflict, sessionId, onClose]);

  const handleMerge = async (allowConflict?: boolean) => {
    if (mergeInFlightRef.current || merging || storeMerging) return;
    if (preview?.hasConflicts && !allowConflict) return;
    mergeInFlightRef.current = true;
    setMerging(true);
    setMergeError(null);
    setMergeErrorCode(null);
    try {
      await mergeWorktree(sessionId);
      const state = useSessionsStore.getState();
      const mergeActionError =
        state.actionError &&
        state.actionError.scope === 'merge' &&
        state.actionError.sessionId === sessionId
          ? state.actionError
          : null;
      const mergedNow = Boolean(
        state.sessions.find((session) => session.id === sessionId)?.worktree?.mergedAt,
      );
      if (mergeActionError) {
        setMergeErrorCode(mergeActionError.code ?? null);
        setMergeError(mergeActionError.message);
        if (mergeActionError.code === 'CONFLICT') void loadPreview();
      } else if (mergedNow) {
        setMergeSuccess(true);
        onClose();
      }
    } catch (error) {
      const apiError = error instanceof ApiError ? error : null;
      setMergeErrorCode(apiError?.code ?? null);
      setMergeError(
        error instanceof Error ? error.message : 'Не удалось выполнить вмерживание ветки',
      );
      if (apiError?.code === 'CONFLICT') {
        void loadPreview();
      }
    } finally {
      mergeInFlightRef.current = false;
      setMerging(false);
    }
  };

  // Если мерж завершился в фоне (после reconnect/опроса статуса) — закрываем модалку.
  useEffect(() => {
    if (worktree.mergedAt) onClose();
  }, [worktree.mergedAt, onClose]);

  const busy = merging || storeMerging;
  busyRef.current = busy;
  const displayMergeError = mergeError ?? storeMergeError?.message ?? null;
  const displayMergeErrorCode = mergeErrorCode ?? storeMergeError?.code ?? null;
  const selectedSquash = selection?.kind === 'squash';
  const selectedCommit = selection?.kind === 'commit' ? selection.hash : null;
  const primaryConfirm: 'merge' | 'resolve-conflict' | 'open-resolution' =
    preview?.existingConflictId
      ? 'open-resolution'
      : preview?.hasConflicts
        ? 'resolve-conflict'
        : 'merge';

  // Регламент модальных окон (9-1.4): фокус внутрь, Tab-ловушка, Esc/клик по фону —
  // отмена (кроме времени операции), Ctrl/Cmd+Enter — основное действие, возврат фокуса.
  useEffect(() => {
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!busyRef.current) onCloseRef.current();
        return;
      }
      if (
        event.key === 'Enter' &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        const confirm = dialogRef.current?.querySelector<HTMLButtonElement>(
          '[data-worktree-merge-confirm="true"]',
        );
        if (confirm && !confirm.disabled) confirm.click();
        return;
      }
      if (event.key === 'Tab') {
        const focusables = dialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (!focusables || focusables.length === 0) {
          event.preventDefault();
          dialogRef.current?.focus({ preventScroll: true });
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (event.shiftKey) {
          if (active === first || !dialogRef.current?.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialogRef.current?.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      const restore = restoreFocusRef.current;
      if (restore?.isConnected) {
        restore.focus?.({ preventScroll: true });
      } else {
        document
          .querySelector<HTMLElement>('[data-session-worktree-state]')
          ?.focus({ preventScroll: true });
      }
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      data-worktree-merge-modal="true"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="worktree-merge-title"
        data-worktree-merge-dialog="true"
        tabIndex={-1}
        className="flex h-[82vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-[#1e1f22] text-slate-200 shadow-2xl outline-none"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-black/40 bg-[#2b2d30] px-4 py-2.5">
          <GitMerge size={16} className="shrink-0 text-violet-300" />
          <div className="min-w-0 flex-1">
            <div id="worktree-merge-title" className="truncate text-sm font-medium text-slate-100">
              Вмерживание ветки <span className="font-mono">{worktree.branch}</span>
              {worktree.baseBranch ? (
                <>
                  {' '}
                  → <span className="font-mono">{worktree.baseBranch}</span>
                </>
              ) : null}
            </div>
            <div className="truncate text-[11px] text-slate-500">
              Squash-коммит: только изменения ветки от состояния на старте; правки основной папки остаются незакоммиченными.
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadPreview()}
            disabled={previewLoading || busy}
            title="Обновить предпросмотр"
            className="rounded-md border border-slate-600 p-1.5 text-slate-300 transition hover:bg-white/10 disabled:cursor-default disabled:opacity-40"
          >
            <RefreshCw size={14} className={previewLoading ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            title="Закрыть (Esc)"
            className="rounded-md border border-slate-600 p-1.5 text-slate-300 transition hover:bg-white/10 disabled:cursor-default disabled:opacity-40"
          >
            <X size={14} />
          </button>
        </div>

        <div className="flex min-h-0 flex-1">
          {previewLoading && !preview ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-sm text-slate-500">
              <Loader2 size={16} className="animate-spin" />
              Подготовка предпросмотра мержа…
            </div>
          ) : previewError ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <div className="max-w-md rounded-xl border border-red-500/30 bg-red-950/20 p-5 text-center text-sm text-red-200">
                <AlertTriangle size={22} className="mx-auto mb-2 text-red-400" />
                <div className="break-words">{previewError}</div>
                <button
                  type="button"
                  onClick={() => void loadPreview()}
                  className="mt-3 rounded-md bg-red-600/80 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500"
                >
                  Повторить
                </button>
              </div>
            </div>
          ) : preview?.hasConflicts ? (
            <>
              <div className="flex w-72 shrink-0 flex-col border-r border-black/40 bg-[#232528]">
                <div className="shrink-0 border-b border-black/30 px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-amber-300">
                  Конфликты ({preview.conflicts.length})
                </div>
                <div className="min-h-0 flex-1 overflow-auto py-1">
                  {preview.branchConflicts.length > 0 && (
                    <div className="px-3 pt-1 pb-1 text-[10px] uppercase tracking-wide text-slate-500">
                      Ветка ↔ основная ветка
                    </div>
                  )}
                  {preview.branchConflicts.map((filePath) => (
                    <button
                      key={`branch:${filePath}`}
                      type="button"
                      onClick={() => setConflictActivePath(filePath)}
                      className={`flex w-full items-center gap-1.5 px-3 py-1 text-left text-xs ${
                        conflictActivePath === filePath
                          ? 'bg-amber-500/15 text-amber-100'
                          : 'text-slate-300 hover:bg-white/5'
                      }`}
                      title={filePath}
                    >
                      <AlertTriangle size={12} className="shrink-0 text-amber-400" />
                      <span className="truncate">{filePath}</span>
                    </button>
                  ))}
                  {preview.workingCopyConflicts.length > 0 && (
                    <div className="px-3 pt-2 pb-1 text-[10px] uppercase tracking-wide text-slate-500">
                      Ветка ↔ правки основной папки
                    </div>
                  )}
                  {preview.workingCopyConflicts.map((filePath) => (
                    <button
                      key={`wc:${filePath}`}
                      type="button"
                      onClick={() => setConflictActivePath(filePath)}
                      className={`flex w-full items-center gap-1.5 px-3 py-1 text-left text-xs ${
                        conflictActivePath === filePath
                          ? 'bg-amber-500/15 text-amber-100'
                          : 'text-slate-300 hover:bg-white/5'
                      }`}
                      title={filePath}
                    >
                      <AlertTriangle size={12} className="shrink-0 text-amber-400" />
                      <span className="truncate">{filePath}</span>
                    </button>
                  ))}
                </div>
                <div className="shrink-0 border-t border-black/30 px-3 py-2 text-[11px] leading-relaxed text-slate-400">
                  Мерж при конфликте не применяется. Запустите разрешение конфликта или исправьте
                  конфликтующие изменения в основной папке и обновите предпросмотр.
                </div>
              </div>
              <div className="flex min-w-0 flex-1 flex-col">
                {conflictLoading ? (
                  <div className="flex flex-1 items-center justify-center gap-2 text-sm text-slate-500">
                    <Loader2 size={16} className="animate-spin" />
                    Загрузка файла конфликта…
                  </div>
                ) : conflictError ? (
                  <div className="flex flex-1 items-center justify-center p-6 text-sm text-red-300">
                    {conflictError}
                  </div>
                ) : conflictFile ? (
                  <>
                    <div className="flex h-9 shrink-0 items-center gap-2 border-b border-black/40 bg-[#2b2d30] px-3">
                      <FileText size={14} className="shrink-0 text-amber-300" />
                      <span className="min-w-0 flex-1 truncate text-xs text-slate-200" title={conflictFile.path}>
                        {conflictFile.path}
                      </span>
                      <span className="shrink-0 text-[11px] text-amber-200">
                        {conflictTypeLabel(conflictFile.conflictType)}
                      </span>
                      {!conflictFile.binary && (
                        <span className="shrink-0 text-[11px] text-slate-400">
                          блоков: {conflictFile.blocks.length || conflictFile.conflictCount}
                        </span>
                      )}
                      {!conflictFile.binary && (
                        <button
                          type="button"
                          onClick={() => setConflictMonaco((value) => !value)}
                          className="shrink-0 rounded border border-slate-600 px-2 py-0.5 text-[10px] text-slate-300 transition hover:bg-white/10"
                        >
                          {conflictMonaco ? 'Текстовый diff' : 'Monaco Diff'}
                        </button>
                      )}
                    </div>
                    {conflictFile.binary || conflictFile.conflictType === 'binary' ? (
                      <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-slate-400">
                        Бинарный конфликт: наша версия {conflictFile.oursExists ? 'есть' : 'удалена'},
                        версия ветки {conflictFile.theirsExists ? 'есть' : 'удалена'}.
                      </div>
                    ) : conflictFile.conflictType === 'modify/delete' ||
                      conflictFile.conflictType === 'delete/modify' ? (
                      <div className="flex flex-1 flex-col overflow-auto p-4 text-xs text-slate-300">
                        <div className="mb-2 text-slate-400">
                          Файл удалён в одной из сторон: {conflictFile.path}
                        </div>
                        <pre className="whitespace-pre-wrap font-mono text-[12px] leading-5">
                          {conflictFile.result ?? conflictFile.ours ?? conflictFile.theirs ?? ''}
                        </pre>
                      </div>
                    ) : conflictMonaco ? (
                      <div className="flex min-h-0 flex-1 flex-col">
                        <div className="shrink-0 border-b border-black/30 bg-[#26282e] px-3 py-1 text-[11px] text-slate-400">
                          Monaco Diff: текущая ветка слева → вливаемая ветка справа
                        </div>
                        <div className="flex min-h-0 flex-1 flex-col">
                          <MonacoDiffViewer
                            oldContent={conflictFile.ours ?? conflictFile.base ?? ''}
                            newContent={conflictFile.theirs ?? ''}
                            path={conflictFile.path}
                          />
                        </div>
                      </div>
                    ) : (
                      <ConflictTextPreview file={conflictFile} />
                    )}
                  </>
                ) : (
                  <div className="flex flex-1 items-center justify-center p-6 text-xs text-slate-500">
                    Выберите конфликтный файл слева.
                  </div>
                )}
              </div>
            </>
          ) : preview ? (
            <>
              <div className="flex w-80 shrink-0 flex-col border-r border-black/40 bg-[#232528]">
                <div className="min-h-0 flex-1 overflow-auto">
                  <div className="px-3 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-violet-300">
                    Будущий squash-коммит
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelection({ kind: 'squash' })}
                    className={`mx-2 mb-2 flex w-[calc(100%-1rem)] items-start gap-2 rounded-md border px-2 py-1.5 text-left transition ${
                      selectedSquash
                        ? 'border-violet-500/60 bg-violet-500/15'
                        : 'border-slate-700/70 hover:bg-white/5'
                    }`}
                  >
                    <GitMerge size={13} className="mt-0.5 shrink-0 text-violet-300" />
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-xs text-slate-100">
                        {preview.commitMessage}
                      </span>
                      <span className="mt-0.5 block text-[11px] text-slate-500">
                        {preview.hasChanges
                          ? `файлов: ${preview.squashFiles.length}`
                          : 'изменений нет'}
                      </span>
                    </span>
                  </button>

                  <div className="px-3 pt-1 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    Последние коммиты {preview.baseBranch ?? ''}
                  </div>
                  {preview.recentCommits.length === 0 ? (
                    <div className="px-3 py-2 text-[11px] text-slate-500">Коммитов нет</div>
                  ) : (
                    <div className="pb-2">
                      {preview.recentCommits.map((commit) => (
                        <button
                          key={commit.hash}
                          type="button"
                          onClick={() => setSelection({ kind: 'commit', hash: commit.hash })}
                          className={`flex w-full items-start gap-2 px-3 py-1.5 text-left text-xs transition ${
                            selectedCommit === commit.hash
                              ? 'bg-blue-500/15 text-slate-100'
                              : 'text-slate-300 hover:bg-white/5'
                          }`}
                        >
                          <GitCommitHorizontal size={13} className="mt-0.5 shrink-0 text-slate-400" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-slate-200" title={commit.subject}>
                              {commit.subject}
                            </span>
                            <span className="block truncate text-[10px] text-slate-500">
                              <span className="font-mono">{commit.shortHash}</span>
                              {' · '}
                              {commit.authorName}
                              {' · '}
                              {formatCommitDate(commit.authorDate)}
                            </span>
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex min-w-0 flex-1">
                <div className="flex w-60 shrink-0 flex-col border-r border-black/40">
                  <div className="flex h-9 shrink-0 items-center border-b border-black/40 bg-[#2b2d30] px-3 text-xs text-slate-400">
                    Файлы {selectedSquash ? 'squash-коммита' : 'коммита'}
                  </div>
                  {filesLoading ? (
                    <div className="flex flex-1 items-center justify-center gap-2 p-4 text-xs text-slate-500">
                      <Loader2 size={14} className="animate-spin" />
                      Загрузка…
                    </div>
                  ) : filesError ? (
                    <div className="p-3 text-xs text-red-300">{filesError}</div>
                  ) : files.length === 0 ? (
                    <div className="p-3 text-xs text-slate-500">
                      {selectedSquash ? 'Изменений нет' : 'Файлов нет'}
                    </div>
                  ) : (
                    <div className="min-h-0 flex-1 overflow-auto py-1">
                      {files.map((file) => (
                        <button
                          key={`${file.oldPath ?? ''}:${file.path}`}
                          type="button"
                          onClick={() => setActivePath(file.path)}
                          className={`flex w-full items-center gap-1.5 px-2.5 py-1 text-left text-xs transition ${
                            activePath === file.path
                              ? 'bg-blue-500/15 text-slate-100'
                              : 'text-slate-300 hover:bg-white/5'
                          }`}
                          title={file.path}
                        >
                          <span
                            className={`w-3 shrink-0 font-mono text-[10px] font-bold ${GIT_STATUS_TEXT_CLASS[file.status]}`}
                            title={GIT_STATUS_LABELS[file.status]}
                          >
                            {GIT_STATUS_LETTERS[file.status]}
                          </span>
                          <span className="truncate">{file.path}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="flex min-w-0 flex-1 flex-col">
                  <GitDiffViewer
                    activePath={activePath}
                    entryStatus={files.find((file) => file.path === activePath)?.status ?? null}
                    diff={diff}
                    diffLoading={diffLoading}
                    diffError={diffError}
                    onRetry={() => setDiffNonce((value) => value + 1)}
                    loadContents={loadContents}
                    resetKey={resetKey}
                    emptyPrompt={
                      selectedSquash
                        ? 'Выберите файл будущего squash-коммита слева, чтобы посмотреть его diff.'
                        : 'Выберите файл коммита слева, чтобы посмотреть его diff.'
                    }
                  />
                </div>
              </div>
            </>
          ) : null}
        </div>

        {(displayMergeError || mergeSuccess) && (
          <div
            className={`mx-4 mb-2 shrink-0 rounded-md border px-3 py-2 text-xs ${
              displayMergeError
                ? 'border-red-500/40 bg-red-950/30 text-red-200'
                : 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200'
            }`}
            data-worktree-merge-error={displayMergeError ? displayMergeErrorCode ?? 'true' : undefined}
          >
            {displayMergeError ? (
              <div className="flex items-start gap-2">
                <AlertTriangle size={14} className="mt-0.5 shrink-0 text-red-400" />
                <div className="min-w-0 flex-1 break-words">
                  {displayMergeError}
                  {displayMergeErrorCode && (
                    <span className="ml-1 font-mono text-[10px] opacity-70">({displayMergeErrorCode})</span>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Check size={14} />
                Ветка вмержена
              </div>
            )}
          </div>
        )}

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-black/40 bg-[#2b2d30] px-4 py-2.5">
          <div className="mr-auto flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px]">
            {preview?.hasConflicts && (
              <span className="flex items-center gap-1.5 text-amber-300">
                <AlertTriangle size={13} />
                Есть конфликты — вмерживание недоступно до их разрешения
              </span>
            )}
            <span className="text-slate-500" data-worktree-merge-shortcut-hint="true">
              Ctrl+Enter — подтвердить · Esc — отмена
            </span>
          </div>
          <button
            ref={cancelRef}
            type="button"
            data-worktree-merge-cancel="true"
            onClick={onClose}
            disabled={busy}
            title="Отмена (Esc)"
            className="rounded-md border border-slate-600 px-3 py-1.5 text-xs text-slate-200 transition hover:bg-white/10 disabled:cursor-default disabled:opacity-50"
          >
            Отмена
          </button>
          {preview?.hasConflicts ? (
            <button
              type="button"
              onClick={() => void handleMerge(true)}
              disabled={busy}
              data-worktree-merge-confirm={
                primaryConfirm === 'resolve-conflict' ? 'true' : undefined
              }
              title={
                primaryConfirm === 'resolve-conflict'
                  ? 'Разрешить конфликт (Ctrl+Enter)'
                  : 'Разрешить конфликт'
              }
              className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/60 bg-amber-600/30 px-3 py-1.5 text-xs font-medium text-amber-100 transition hover:bg-amber-600/45 disabled:cursor-default disabled:opacity-50"
            >
              {busy ? <Loader2 size={13} className="animate-spin" /> : <GitMerge size={13} />}
              Разрешить конфликт
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleMerge(false)}
              disabled={busy || previewLoading || !preview || !preview.hasChanges}
              data-worktree-merge-confirm={primaryConfirm === 'merge' ? 'true' : undefined}
              title={
                preview && !preview.hasChanges
                  ? 'В ветке нет изменений для вмерживания'
                  : primaryConfirm === 'merge'
                    ? 'Влить ветку squash-коммитом (Ctrl+Enter)'
                    : 'Влить ветку squash-коммитом'
              }
              className="inline-flex items-center gap-1.5 rounded-md bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-violet-500 disabled:cursor-default disabled:opacity-50"
            >
              {busy ? <Loader2 size={13} className="animate-spin" /> : <GitBranch size={13} />}
              {busy ? 'Вмерживание…' : 'Вмержить'}
            </button>
          )}
          {preview?.existingConflictId && (
            <button
              type="button"
              onClick={openResolution}
              disabled={busy}
              data-worktree-merge-confirm={
                primaryConfirm === 'open-resolution' ? 'true' : undefined
              }
              title={
                primaryConfirm === 'open-resolution'
                  ? 'Открыть разрешение (Ctrl+Enter)'
                  : 'Открыть разрешение'
              }
              className="rounded-md border border-slate-600 px-3 py-1.5 text-xs text-slate-200 transition hover:bg-white/10 disabled:cursor-default disabled:opacity-50"
            >
              Открыть разрешение
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
