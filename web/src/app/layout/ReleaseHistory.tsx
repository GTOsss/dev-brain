import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { AlertTriangle, Check, Copy } from 'lucide-react';
import type { RuntimeReleaseNote } from '@/modules/runtime';
import {
  findReleaseNoteIndex,
  normalizeReleaseVersion,
  parseReleaseMarkdown,
  resolveDefaultReleaseIndex,
} from '@/modules/runtime';
import { MarkdownContent } from '@/shared/ui/MarkdownContent';

interface ReleaseHistoryProps {
  releases: readonly RuntimeReleaseNote[];
  /** Приоритет выбора релиза по умолчанию: обновление, активный, последний. */
  preferredVersions: readonly (string | null | undefined)[];
  /** Версия активного релиза для отметки в сайдбаре и шапке. */
  activeVersion?: string | null;
  /** Версия доступного обновления для отметки в сайдбаре и шапке. */
  availableUpdateVersion?: string | null;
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
 * Просмотр истории релизов в Help → About: слева сайдбар со списком всех релизов,
 * справа шапка выбранного релиза и прокручиваемый markdown-список изменений.
 */
export function ReleaseHistory({
  releases,
  preferredVersions,
  activeVersion,
  availableUpdateVersion,
}: ReleaseHistoryProps) {
  const [selectedVersion, setSelectedVersion] = useState<string | null>(null);
  const [copiedSha, setCopiedSha] = useState<string | null>(null);
  const [copyErrorSha, setCopyErrorSha] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const normalizedActive = activeVersion ? normalizeReleaseVersion(activeVersion) : '';
  const normalizedUpdate = availableUpdateVersion
    ? normalizeReleaseVersion(availableUpdateVersion)
    : '';
  const defaultIndex = resolveDefaultReleaseIndex(releases, preferredVersions);
  const selectedIndex = selectedVersion
    ? findReleaseNoteIndex(releases, selectedVersion)
    : -1;
  const index = releases.length > 0 ? (selectedIndex >= 0 ? selectedIndex : defaultIndex) : -1;

  useEffect(() => {
    if (index >= 0) itemRefs.current[index]?.scrollIntoView?.({ block: 'nearest' });
  }, [index]);

  if (releases.length === 0) return null;

  const current = releases[index];
  if (!current) return null;

  const normalizedVersion = normalizeReleaseVersion(current.version);
  const tag = current.tag || `v${normalizedVersion}`;
  const entries = parseReleaseMarkdown(current.markdown);
  const currentIsActive = Boolean(normalizedActive && normalizedVersion === normalizedActive);
  const currentIsUpdate = Boolean(normalizedUpdate && normalizedVersion === normalizedUpdate);

  const selectIndex = (nextIndex: number, moveFocus = false) => {
    if (nextIndex < 0 || nextIndex >= releases.length) return;
    setSelectedVersion(releases[nextIndex].version);
    if (moveFocus) {
      const item = itemRefs.current[nextIndex];
      item?.focus({ preventScroll: true });
      item?.scrollIntoView?.({ block: 'nearest' });
    }
  };

  const handleListKeyDown = (event: ReactKeyboardEvent<HTMLUListElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      selectIndex(index + 1, true);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      selectIndex(index - 1, true);
    } else if (event.key === 'Home') {
      event.preventDefault();
      selectIndex(0, true);
    } else if (event.key === 'End') {
      event.preventDefault();
      selectIndex(releases.length - 1, true);
    }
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
      className="flex min-h-0 flex-1 text-xs"
    >
      <aside className="flex w-56 shrink-0 flex-col border-r border-slate-700/60 bg-[#232528]">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-700/50 px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          <span>Релизы</span>
          <span className="font-mono text-[10px] text-slate-500">{releases.length}</span>
        </div>
        <ul
          className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2"
          aria-label="Список релизов"
          onKeyDown={handleListKeyDown}
        >
          {releases.map((note, itemIndex) => {
            const itemVersion = normalizeReleaseVersion(note.version);
            const itemTag = note.tag || `v${itemVersion}`;
            const isSelected = itemIndex === index;
            const isActive = Boolean(normalizedActive && itemVersion === normalizedActive);
            const isUpdate = Boolean(normalizedUpdate && itemVersion === normalizedUpdate);
            return (
              <li key={`${itemVersion}-${itemIndex}`}>
                <button
                  ref={(node) => {
                    itemRefs.current[itemIndex] = node;
                  }}
                  type="button"
                  data-about-release-item={itemVersion}
                  data-about-release-item-index={itemIndex}
                  data-about-release-selected={isSelected ? 'true' : 'false'}
                  data-about-release-active={isActive ? 'true' : undefined}
                  data-about-release-update={isUpdate ? 'true' : undefined}
                  aria-current={isSelected ? 'true' : undefined}
                  onClick={() => selectIndex(itemIndex)}
                  className={`w-full rounded-md border px-2.5 py-2 text-left transition ${
                    isSelected
                      ? 'border-blue-400/60 bg-blue-500/10 text-slate-100'
                      : 'border-transparent text-slate-300 hover:bg-white/5 hover:text-slate-100'
                  }`}
                >
                  <span className="block truncate font-mono text-xs font-semibold">{itemTag}</span>
                  {(isActive || isUpdate) && (
                    <span className="mt-1 flex flex-wrap gap-1">
                      {isActive && (
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-emerald-300">
                          Активный
                        </span>
                      )}
                      {isUpdate && (
                        <span className="rounded bg-blue-500/20 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-blue-200">
                          Обновление
                        </span>
                      )}
                    </span>
                  )}
                  {note.date && (
                    <span className="mt-1 block text-[10px] text-slate-500">{note.date}</span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-slate-700/60 bg-[#25272b] px-4 py-2.5">
          <span
            data-about-release-version={normalizedVersion}
            className="font-mono text-sm font-semibold text-slate-100"
          >
            {tag}
          </span>
          {current.date && (
            <span data-about-release-date="true" className="text-[11px] text-slate-400">
              {current.date}
            </span>
          )}
          {currentIsActive && (
            <span
              data-about-release-status="active"
              className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-emerald-300"
            >
              Активный
            </span>
          )}
          {currentIsUpdate && (
            <span
              data-about-release-status="update"
              className="rounded bg-blue-500/20 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-blue-200"
            >
              Доступно обновление
            </span>
          )}
          <span className="ml-auto text-[10px] text-slate-500">
            Релиз {index + 1} из {releases.length}
          </span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto bg-[#1e1f22] p-4">
          {entries.length === 0 ? (
            <div className="text-slate-400">Нет изменений, видимых пользователю.</div>
          ) : (
            <div className="space-y-3">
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
                        <MarkdownContent content={entry.title} inline />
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
                      <div className="mt-1 text-[11px] text-slate-400">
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
    </div>
  );
}
