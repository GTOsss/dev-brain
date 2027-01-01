import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, ChevronLeft, ChevronRight, Copy } from 'lucide-react';
import type { RuntimeReleaseNote } from '@/modules/runtime';
import {
  findReleaseNoteIndex,
  parseReleaseMarkdown,
  resolveDefaultReleaseIndex,
} from '@/modules/runtime';
import { MarkdownContent } from '@/shared/ui/MarkdownContent';

interface ReleaseHistoryProps {
  releases: readonly RuntimeReleaseNote[];
  /** Приоритет выбора релиза по умолчанию: обновление, активный, последний. */
  preferredVersions: readonly (string | null | undefined)[];
}

function ReleaseEntryCopyButton({
  sha,
  copied,
  failed,
  onCopy,
}: {
  sha: string;
  copied: boolean;
  failed: boolean;
  onCopy: () => void;
}) {
  const label = copied
    ? 'Скопировано'
    : failed
      ? 'Не удалось скопировать'
      : 'Копировать id коммита';
  return (
    <button
      type="button"
      data-about-copy-commit={sha}
      title={label}
      aria-label={`Копировать id коммита ${sha}`}
      onClick={onCopy}
      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-slate-400 transition hover:bg-white/10 hover:text-slate-100"
    >
      {copied ? (
        <Check size={12} className="text-emerald-400" />
      ) : failed ? (
        <AlertTriangle size={12} className="text-red-400" />
      ) : (
        <Copy size={12} />
      )}
    </button>
  );
}

/**
 * Просмотр истории релизов в Help → About: один выбранный релиз за раз,
 * навигация стрелками влево/вправо, ссылки на коммиты и копирование их id.
 */
export function ReleaseHistory({ releases, preferredVersions }: ReleaseHistoryProps) {
  const [selectedVersion, setSelectedVersion] = useState<string | null>(null);
  const [copiedSha, setCopiedSha] = useState<string | null>(null);
  const [copyErrorSha, setCopyErrorSha] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  if (releases.length === 0) return null;

  const defaultIndex = resolveDefaultReleaseIndex(releases, preferredVersions);
  const selectedIndex = selectedVersion
    ? findReleaseNoteIndex(releases, selectedVersion)
    : -1;
  const index = selectedIndex >= 0 ? selectedIndex : defaultIndex;
  const current = releases[index];
  if (!current) return null;

  const normalizedVersion = current.version.replace(/^v/i, '');
  const tag = current.tag || `v${normalizedVersion}`;
  const entries = parseReleaseMarkdown(current.markdown);

  const selectIndex = (nextIndex: number) => {
    if (nextIndex < 0 || nextIndex >= releases.length) return;
    setSelectedVersion(releases[nextIndex].version);
  };

  const handleCopy = async (sha: string) => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Буфер обмена недоступен');
      }
      await navigator.clipboard.writeText(sha);
      setCopiedSha(sha);
      setCopyErrorSha(null);
    } catch {
      setCopiedSha(null);
      setCopyErrorSha(sha);
    }
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedSha(null);
      setCopyErrorSha(null);
      copyTimerRef.current = null;
    }, 2000);
  };

  return (
    <div
      data-about-changelog="true"
      data-about-release-current={normalizedVersion}
      data-about-release-index={index}
      data-about-release-count={releases.length}
      role="group"
      aria-label="История релизов"
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          selectIndex(index - 1);
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          selectIndex(index + 1);
        }
      }}
    >
      <div className="mb-2 flex items-center gap-2 rounded-lg border border-slate-700/60 bg-[#1e1f22] px-2 py-1.5">
        <button
          type="button"
          data-about-release-prev="true"
          aria-label="Предыдущий релиз"
          title="Предыдущий релиз"
          disabled={index <= 0}
          onClick={() => selectIndex(index - 1)}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-slate-700 text-slate-300 transition hover:bg-white/10 hover:text-white disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-slate-300"
        >
          <ChevronLeft size={15} />
        </button>
        <div className="min-w-0 flex-1 text-center">
          <div className="flex flex-wrap items-baseline justify-center gap-x-2 gap-y-0.5">
            <span
              data-about-release-version={normalizedVersion}
              className="font-mono text-xs font-semibold text-slate-100"
            >
              {tag}
            </span>
            {current.date && (
              <span data-about-release-date="true" className="text-[11px] text-slate-400">
                {current.date}
              </span>
            )}
          </div>
          <div className="text-[10px] text-slate-500">
            Релиз {index + 1} из {releases.length}
          </div>
        </div>
        <button
          type="button"
          data-about-release-next="true"
          aria-label="Следующий релиз"
          title="Следующий релиз"
          disabled={index >= releases.length - 1}
          onClick={() => selectIndex(index + 1)}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-slate-700 text-slate-300 transition hover:bg-white/10 hover:text-white disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-slate-300"
        >
          <ChevronRight size={15} />
        </button>
      </div>

      <div className="max-h-64 overflow-y-auto rounded-lg border border-slate-700/60 bg-[#1e1f22] p-3">
        {entries.length === 0 ? (
          <div className="text-slate-400">Нет изменений, видимых пользователю.</div>
        ) : (
          <div className="space-y-2.5">
            {entries.map((entry) =>
              entry.kind === 'commit' ? (
                <div
                  key={entry.id}
                  data-about-release-entry="commit"
                  data-commit-sha={entry.commitSha}
                >
                  <div className="flex items-start gap-1.5">
                    <a
                      href={entry.commitUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      data-about-commit-link="true"
                      title={`Открыть коммит ${entry.commitSha} на GitHub`}
                      className="min-w-0 break-words font-medium text-blue-400 underline decoration-blue-400/40 underline-offset-2 transition hover:text-blue-300 hover:decoration-blue-300"
                    >
                      {entry.title}
                    </a>
                    <span className="mt-0.5 shrink-0 font-mono text-[10px] text-slate-500">
                      {entry.shortSha}
                    </span>
                    <ReleaseEntryCopyButton
                      sha={entry.commitSha}
                      copied={copiedSha === entry.commitSha}
                      failed={copyErrorSha === entry.commitSha}
                      onCopy={() => void handleCopy(entry.commitSha)}
                    />
                    <span role="status" aria-live="polite" className="sr-only">
                      {copiedSha === entry.commitSha
                        ? 'Скопировано'
                        : copyErrorSha === entry.commitSha
                          ? 'Не удалось скопировать'
                          : ''}
                    </span>
                  </div>
                  {entry.descriptionMarkdown && (
                    <div className="mt-0.5 text-[11px] text-slate-400">
                      <MarkdownContent content={entry.descriptionMarkdown} />
                    </div>
                  )}
                </div>
              ) : (
                <div key={entry.id} data-about-release-entry="text">
                  <MarkdownContent content={entry.markdown} />
                </div>
              ),
            )}
          </div>
        )}
      </div>
    </div>
  );
}
