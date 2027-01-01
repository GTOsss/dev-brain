import { useEffect, useState } from 'react';
import { AlertCircle, FileText, Loader2, RefreshCw } from 'lucide-react';
import { FileTypeIcon } from '@/modules/projects/components/FileTypeIcon';
import { GIT_STATUS_LABELS, GIT_STATUS_LETTERS, GIT_STATUS_TEXT_CLASS } from '@/modules/git/status';
import { MonacoDiffViewer } from '@/modules/editor/components/MonacoDiffViewer';
import type { GitFileStatus, ProjectGitFileDiff } from '@/shared/types';

export interface GitDiffViewerContents {
  oldContent: string;
  newContent: string;
  binary: boolean;
  truncated?: boolean;
  notice?: string | null;
}

interface GitDiffViewerProps {
  activePath: string | null;
  entryStatus?: GitFileStatus | null;
  diff: ProjectGitFileDiff | null;
  diffLoading: boolean;
  diffError: string | null;
  onRetry: () => void;
  loadContents: (path: string) => Promise<GitDiffViewerContents>;
  /** Сброс переключателя Monaco и загруженных версий (например, при смене коммита). */
  resetKey: string;
  emptyPrompt?: string;
}

function basename(relativePath: string): string {
  const index = relativePath.lastIndexOf('/');
  return index === -1 ? relativePath : relativePath.slice(index + 1);
}

/**
 * Универсальный просмотр diff одного файла: текстовый рендер hunks и
 * read-only side-by-side в Monaco (ленивая загрузка полных версий файла).
 */
export function GitDiffViewer({
  activePath,
  entryStatus,
  diff,
  diffLoading,
  diffError,
  onRetry,
  loadContents,
  resetKey,
  emptyPrompt = 'Выберите файл в списке изменений слева, чтобы посмотреть его diff.',
}: GitDiffViewerProps) {
  const [monacoMode, setMonacoMode] = useState(false);
  const [contents, setContents] = useState<GitDiffViewerContents | null>(null);
  const [contentsError, setContentsError] = useState<string | null>(null);

  useEffect(() => {
    setMonacoMode(false);
    setContents(null);
    setContentsError(null);
  }, [resetKey, activePath]);

  useEffect(() => {
    if (!monacoMode || !activePath) return;
    let cancelled = false;
    setContents(null);
    setContentsError(null);
    loadContents(activePath)
      .then((result) => {
        if (!cancelled) setContents(result);
      })
      .catch((error) => {
        if (!cancelled) {
          setContentsError(
            error instanceof Error ? error.message : 'Не удалось загрузить diff',
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [monacoMode, activePath, resetKey, loadContents]);

  if (!activePath) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-9 shrink-0 items-center border-b border-black/40 bg-[#2b2d30] px-3 text-xs text-slate-500">
          Diff
        </div>
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <div className="max-w-sm text-center text-xs leading-relaxed text-slate-500">
            {emptyPrompt}
          </div>
        </div>
      </div>
    );
  }

  const displayName = basename(activePath);
  const currentDiff = diff?.path === activePath ? diff : null;
  const showInitialLoader = diffLoading && !currentDiff;
  const visibleStatus = currentDiff?.status ?? entryStatus ?? 'modified';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-black/40 bg-[#2b2d30] px-3">
        <FileTypeIcon name={displayName} type="file" size={15} className="shrink-0" />
        <span
          className="min-w-0 truncate text-xs text-slate-200"
          title={activePath}
        >
          {activePath}
        </span>
        {currentDiff?.oldPath && (
          <span className="shrink-0 truncate text-[11px] text-slate-500">
            ← {currentDiff.oldPath}
          </span>
        )}
        <span
          className={`shrink-0 font-mono text-[11px] font-bold ${
            GIT_STATUS_TEXT_CLASS[visibleStatus]
          }`}
          title={GIT_STATUS_LABELS[visibleStatus]}
        >
          {GIT_STATUS_LETTERS[visibleStatus]}
        </span>
        {currentDiff && !currentDiff.binary && (
          <span className="ml-auto flex shrink-0 items-center gap-2 font-mono text-[11px]">
            <span className="text-emerald-400">+{currentDiff.additions}</span>
            <span className="text-red-400">−{currentDiff.deletions}</span>
          </span>
        )}
        {currentDiff && !currentDiff.binary && (
          <button
            type="button"
            onClick={() => setMonacoMode((value) => !value)}
            className="ml-2 shrink-0 rounded border border-slate-600 px-2 py-0.5 text-[10px] text-slate-300 transition hover:bg-white/10"
            title="Переключить представление diff"
          >
            {monacoMode ? 'Текстовый diff' : 'Monaco Diff'}
          </button>
        )}
      </div>

      {showInitialLoader ? (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-slate-500">
          <Loader2 size={16} className="animate-spin" />
          Загрузка diff…
        </div>
      ) : diffError && !currentDiff ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <div className="max-w-md rounded-xl border border-red-500/30 bg-red-950/20 p-5 text-center">
            <AlertCircle size={24} className="mx-auto mb-2 text-red-400" />
            <div className="break-words text-sm text-red-200">{diffError}</div>
            <button
              type="button"
              onClick={onRetry}
              className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-red-600/80 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-red-500"
            >
              <RefreshCw size={13} />
              Повторить
            </button>
          </div>
        </div>
      ) : !currentDiff ? (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-slate-500">
          <Loader2 size={16} className="animate-spin" />
          Загрузка diff…
        </div>
      ) : currentDiff.binary ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <div className="max-w-md rounded-xl border border-slate-700/70 bg-[#2b2d30] p-5 text-center">
            <FileText size={26} className="mx-auto mb-2 text-slate-500" />
            <div className="text-sm font-medium text-slate-200">Бинарный файл</div>
            <div className="mt-1 text-xs leading-relaxed text-slate-400">
              Изменения файла «{displayName}» нельзя показать как текст.
            </div>
          </div>
        </div>
      ) : (
        <>
          {currentDiff.notice && (
            <div className="flex shrink-0 items-center gap-2 border-b border-amber-500/20 bg-amber-950/25 px-3 py-1.5 text-xs text-amber-300">
              <AlertCircle size={13} className="shrink-0 text-amber-400" />
              {currentDiff.notice}
            </div>
          )}
          {monacoMode && !currentDiff.binary ? (
            <div className="flex min-h-0 flex-1 flex-col">
              {contentsError ? (
                <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-xs text-red-300">
                  {contentsError}
                </div>
              ) : !contents ? (
                <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-slate-500">
                  <Loader2 size={16} className="animate-spin" />
                  Загрузка Monaco Diff…
                </div>
              ) : contents.binary ? (
                <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-xs text-slate-400">
                  Бинарный файл нельзя показать в Diff-редакторе.
                </div>
              ) : (
                <>
                  {contents.notice && (
                    <div className="flex shrink-0 items-center gap-2 border-b border-amber-500/20 bg-amber-950/25 px-3 py-1.5 text-xs text-amber-300">
                      <AlertCircle size={13} className="shrink-0 text-amber-400" />
                      {contents.notice}
                    </div>
                  )}
                  <MonacoDiffViewer
                    oldContent={contents.oldContent}
                    newContent={contents.newContent}
                    path={activePath}
                  />
                </>
              )}
            </div>
          ) : currentDiff.hunks.length === 0 ? (
            <div className="flex min-h-0 flex-1 items-center justify-center p-6">
              <div className="max-w-sm text-center text-xs leading-relaxed text-slate-500">
                {currentDiff.truncated
                  ? 'Diff не показан из-за размера файла.'
                  : 'Нет текстовых изменений — возможно, изменены только права доступа или пустой файл.'}
              </div>
            </div>
          ) : (
            <div
              className="min-h-0 flex-1 overflow-auto bg-[#1e1f22] font-mono text-[12.5px] leading-5 text-slate-300"
              style={{ tabSize: 2 }}
            >
              <div className="min-w-max">
                {currentDiff.hunks.map((hunk, hunkIndex) => (
                  <div key={hunkIndex}>
                    <div
                      className="sticky left-0 border-y border-[#2b2d30] bg-[#26282e] px-3 py-0.5 text-[11px] text-slate-500"
                      title={hunk.header}
                    >
                      {hunk.header}
                    </div>
                    {hunk.lines.map((line, lineIndex) => (
                      <div
                        key={lineIndex}
                        className={`flex ${
                          line.type === 'add'
                            ? 'bg-emerald-500/10'
                            : line.type === 'del'
                              ? 'bg-red-500/10'
                              : ''
                        }`}
                      >
                        <span className="w-10 shrink-0 select-none border-r border-[#2b2d30] pr-2 text-right text-[11px] text-slate-600">
                          {line.oldLine ?? ''}
                        </span>
                        <span className="w-10 shrink-0 select-none border-r border-[#2b2d30] pr-2 text-right text-[11px] text-slate-600">
                          {line.newLine ?? ''}
                        </span>
                        <span
                          className={`w-5 shrink-0 select-none text-center ${
                            line.type === 'add'
                              ? 'text-emerald-400'
                              : line.type === 'del'
                                ? 'text-red-400'
                                : 'text-slate-600'
                          }`}
                        >
                          {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}
                        </span>
                        <span
                          className={`whitespace-pre pl-1 pr-8 ${
                            line.type === 'add'
                              ? 'text-emerald-200'
                              : line.type === 'del'
                                ? 'text-red-200'
                                : ''
                          }`}
                        >
                          {line.content === '' ? '\u00A0' : line.content}
                        </span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
