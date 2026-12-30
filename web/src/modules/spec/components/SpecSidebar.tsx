import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  Loader2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type { ProjectSpecFile, ProjectSpecSection } from '@/shared/types';
import { formatSpecDisplayName, formatSpecPath } from '@/shared/specPaths';
import { getListPageStep, getPageTargetIndex } from '@/shared/ui/listKeyboard';
import { getTreeFoldAllShortcut } from '@/shared/ui/shortcuts';
import { useProjectsStore } from '@/modules/projects/store';
import { useSpecStore } from '../store';

interface SpeedSearchState {
  query: string;
  matchIndex: number;
}

type SpecRow =
  | { kind: 'section'; key: string; section: ProjectSpecSection }
  | { kind: 'file'; key: string; section: ProjectSpecSection; file: ProjectSpecFile };

function sectionKey(name: string) {
  return `section:${name}`;
}

function fileKey(relativePath: string) {
  return `file:${relativePath}`;
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const needle = query.trim();
  if (!needle) return <>{text}</>;
  const index = text.toLowerCase().indexOf(needle.toLowerCase());
  if (index === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, index)}
      <span className="rounded-sm bg-blue-500/50 text-white">
        {text.slice(index, index + needle.length)}
      </span>
      {text.slice(index + needle.length)}
    </>
  );
}

function fileHaystack(section: ProjectSpecSection, file: ProjectSpecFile): string {
  return `${section.name} ${formatSpecDisplayName(section.name)} ${file.name} ${formatSpecDisplayName(file.name)} ${file.path} ${file.relativePath} ${file.title} ${file.description}`.toLowerCase();
}

export function SpecSidebar() {
  const activeProjectId = useProjectsStore((state) => state.activeProjectId);
  const projectPath = useProjectsStore(
    (state) => state.projects.find((project) => project.id === state.activeProjectId)?.path ?? '',
  );
  const sections = useSpecStore((state) => state.sections);
  const loading = useSpecStore((state) => state.loading);
  const error = useSpecStore((state) => state.error);
  const expanded = useSpecStore((state) => state.expanded);
  const selectedPath = useSpecStore((state) => state.selectedPath);
  const load = useSpecStore((state) => state.load);
  const refresh = useSpecStore((state) => state.refresh);
  const selectFile = useSpecStore((state) => state.selectFile);
  const toggleSection = useSpecStore((state) => state.toggleSection);
  const expandAll = useSpecStore((state) => state.expandAll);
  const collapseAll = useSpecStore((state) => state.collapseAll);

  const listRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const speedSearchInputRef = useRef<HTMLInputElement | null>(null);
  const [cursor, setCursor] = useState<string | null>(
    selectedPath ? fileKey(selectedPath) : null,
  );
  const [listFocused, setListFocused] = useState(false);
  const [speedSearch, setSpeedSearch] = useState<SpeedSearchState | null>(null);

  useEffect(() => {
    void load(activeProjectId);
  }, [activeProjectId, load]);

  useEffect(() => {
    if (!selectedPath) return;
    setCursor(fileKey(selectedPath));
  }, [selectedPath]);

  useEffect(() => {
    if (!cursor && sections.length > 0 && !loading) {
      const firstSection = sections[0];
      setCursor(sectionKey(firstSection.name));
    }
  }, [cursor, sections, loading]);

  const speedSearchOpen = speedSearch !== null;
  useEffect(() => {
    if (!speedSearchOpen) return;
    const input = speedSearchInputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    const length = input.value.length;
    input.setSelectionRange(length, length);
  }, [speedSearchOpen]);

  const allFileRows = useMemo<Array<Extract<SpecRow, { kind: 'file' }>>>(
    () =>
      sections.flatMap((section) =>
        section.files.map((file) => ({
          kind: 'file' as const,
          key: fileKey(file.relativePath),
          section,
          file,
        })),
      ),
    [sections],
  );

  const findMatches = (query: string) => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    return allFileRows.filter((row) => fileHaystack(row.section, row.file).includes(needle));
  };

  const speedSearchMatches = useMemo(
    () => findMatches(speedSearch?.query ?? ''),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allFileRows, speedSearch?.query],
  );
  const searchActive = speedSearch !== null && speedSearch.query.trim().length > 0;

  const visibleRows = useMemo<SpecRow[]>(() => {
    const rows: SpecRow[] = [];
    if (searchActive) {
      const bySection = new Map<string, Array<Extract<SpecRow, { kind: 'file' }>>>();
      for (const row of speedSearchMatches) {
        const list = bySection.get(row.section.name) ?? [];
        list.push(row);
        bySection.set(row.section.name, list);
      }
      for (const section of sections) {
        const files = bySection.get(section.name);
        if (!files || files.length === 0) continue;
        rows.push({ kind: 'section', key: sectionKey(section.name), section });
        rows.push(...files);
      }
      return rows;
    }
    for (const section of sections) {
      rows.push({ kind: 'section', key: sectionKey(section.name), section });
      if (expanded[section.name] === false) continue;
      for (const file of section.files) {
        rows.push({
          kind: 'file',
          key: fileKey(file.relativePath),
          section,
          file,
        });
      }
    }
    return rows;
  }, [sections, expanded, searchActive, speedSearchMatches]);

  useEffect(() => {
    if (!cursor) return;
    rowRefs.current.get(cursor)?.scrollIntoView({ block: 'nearest' });
  }, [cursor, visibleRows]);

  const activeSpeedSearchIndex =
    speedSearch && speedSearchMatches.length > 0
      ? Math.min(Math.max(0, speedSearch.matchIndex), speedSearchMatches.length - 1)
      : -1;

  const startSpeedSearch = (initialKey: string) => {
    const matches = findMatches(initialKey);
    setSpeedSearch({ query: initialKey, matchIndex: 0 });
    if (matches[0]) {
      setCursor(matches[0].key);
      void selectFile(matches[0].file.relativePath);
    }
  };

  const updateSpeedSearchQuery = (value: string) => {
    const matches = findMatches(value);
    setSpeedSearch({ query: value, matchIndex: 0 });
    if (matches[0]) {
      setCursor(matches[0].key);
      void selectFile(matches[0].file.relativePath);
    }
  };

  const moveSpeedSearch = (delta: number) => {
    if (!speedSearch) return;
    const matches = findMatches(speedSearch.query);
    if (matches.length === 0) return;
    const base = Math.min(Math.max(0, speedSearch.matchIndex), matches.length - 1);
    const matchIndex = (base + delta + matches.length) % matches.length;
    setSpeedSearch({ ...speedSearch, matchIndex });
    setCursor(matches[matchIndex].key);
    void selectFile(matches[matchIndex].file.relativePath);
  };

  const closeSpeedSearch = (refocusList = true) => {
    setSpeedSearch(null);
    if (refocusList) {
      window.requestAnimationFrame(() => listRef.current?.focus({ preventScroll: true }));
    }
  };

  const scrollPreviewWithShiftKey = (event: ReactKeyboardEvent<HTMLElement>): boolean => {
    if (!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
    const key = event.key;
    if (
      key !== 'ArrowUp' &&
      key !== 'ArrowDown' &&
      key !== 'ArrowLeft' &&
      key !== 'ArrowRight' &&
      key !== 'PageUp' &&
      key !== 'PageDown'
    ) {
      return false;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea')) return false;
    const scroller = document.querySelector<HTMLElement>('[data-spec-preview-scroll="true"]');
    if (!scroller) return false;
    event.preventDefault();
    event.stopPropagation();
    const lineStep = 48;
    const pageStep = Math.max(120, Math.round(scroller.clientHeight * 0.85));
    switch (key) {
      case 'ArrowUp':
        scroller.scrollTop -= lineStep;
        break;
      case 'ArrowDown':
        scroller.scrollTop += lineStep;
        break;
      case 'ArrowLeft':
        scroller.scrollLeft -= lineStep;
        break;
      case 'ArrowRight':
        scroller.scrollLeft += lineStep;
        break;
      case 'PageUp':
        scroller.scrollTop -= pageStep;
        break;
      case 'PageDown':
        scroller.scrollTop += pageStep;
        break;
    }
    return true;
  };

  const handleListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (scrollPreviewWithShiftKey(event)) return;
    const key = event.key;
    const currentIndex = cursor ? visibleRows.findIndex((row) => row.key === cursor) : -1;
    const currentRow = currentIndex >= 0 ? visibleRows[currentIndex] : null;

    if (
      key === 'ArrowDown' ||
      key === 'ArrowUp' ||
      key === 'PageDown' ||
      key === 'PageUp' ||
      key === 'Home' ||
      key === 'End'
    ) {
      event.preventDefault();
      if (visibleRows.length === 0) return;
      let nextIndex = 0;
      if (key === 'Home') nextIndex = 0;
      else if (key === 'End') nextIndex = visibleRows.length - 1;
      else if (key === 'PageDown' || key === 'PageUp') {
        const referenceRow = cursor ? rowRefs.current.get(cursor) : null;
        const pageStep = getListPageStep(listRef.current, referenceRow ?? null);
        nextIndex = getPageTargetIndex(
          key === 'PageDown' ? 'down' : 'up',
          currentIndex,
          visibleRows.length,
          pageStep,
        );
      } else if (currentIndex < 0) {
        nextIndex = key === 'ArrowDown' ? 0 : visibleRows.length - 1;
      } else {
        const delta = key === 'ArrowDown' ? 1 : -1;
        nextIndex = Math.min(visibleRows.length - 1, Math.max(0, currentIndex + delta));
      }
      const next = visibleRows[nextIndex];
      if (next) setCursor(next.key);
      return;
    }

    if (key === 'Enter') {
      if (!currentRow) return;
      event.preventDefault();
      event.stopPropagation();
      if (currentRow.kind === 'file') {
        setCursor(currentRow.key);
        void selectFile(currentRow.file.relativePath);
      } else {
        toggleSection(currentRow.section.name);
      }
      return;
    }

    if (key === 'ArrowRight') {
      if (!currentRow) return;
      event.preventDefault();
      if (currentRow.kind === 'section') {
        if (expanded[currentRow.section.name] === false) {
          toggleSection(currentRow.section.name);
          return;
        }
        const nextRow = visibleRows[currentIndex + 1];
        if (nextRow && nextRow.kind === 'file' && nextRow.section.name === currentRow.section.name) {
          setCursor(nextRow.key);
        }
      }
      return;
    }

    if (key === 'ArrowLeft') {
      if (!currentRow) return;
      event.preventDefault();
      if (currentRow.kind === 'section') {
        if (expanded[currentRow.section.name] !== false) {
          toggleSection(currentRow.section.name);
        }
        return;
      }
      const parentRow = visibleRows.find(
        (row) => row.kind === 'section' && row.section.name === currentRow.section.name,
      );
      if (parentRow) setCursor(parentRow.key);
      return;
    }

    if (key === 'F5') {
      event.preventDefault();
      event.stopPropagation();
      void refresh();
      return;
    }

    if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      startSpeedSearch(key);
    }
  };

  const handleSpeedSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveSpeedSearch(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveSpeedSearch(-1);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const index = activeSpeedSearchIndex >= 0 ? activeSpeedSearchIndex : 0;
      const match = speedSearchMatches[index];
      if (match) {
        setCursor(match.key);
        void selectFile(match.file.relativePath);
      }
      closeSpeedSearch();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSpeedSearch();
    }
  };

  const handleRootKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (scrollPreviewWithShiftKey(event)) return;
    const treeFold = getTreeFoldAllShortcut(event.nativeEvent);
    if (treeFold) {
      event.preventDefault();
      event.stopPropagation();
      if (treeFold === 'expand-all') expandAll();
      else collapseAll();
      return;
    }
    if (event.key === 'F5') {
      event.preventDefault();
      event.stopPropagation();
      void refresh();
    }
  };

  const query = speedSearch?.query ?? '';
  const searchQuery = searchActive ? query : '';

  return (
    <div
      data-spec-sidebar="true"
      className="flex h-full min-h-0 flex-col bg-[#2b2d30]"
      onKeyDown={handleRootKeyDown}
    >
      <div className="flex shrink-0 items-center gap-1.5 border-b border-black/30 px-2.5 py-2">
        <FileText size={14} className="shrink-0 text-blue-400" />
        <span className="min-w-0 flex-1 truncate text-xs font-semibold uppercase tracking-wide text-slate-200">
          Спецификация
        </span>
        <button
          type="button"
          title="Обновить (F5)"
          aria-label="Обновить спецификацию"
          onClick={() => void refresh()}
          className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
        >
          <RefreshCw size={13} />
        </button>
      </div>
      <div
        title={projectPath}
        className="shrink-0 truncate border-b border-black/20 px-2.5 py-1 font-mono text-[10px] text-slate-500"
      >
        {projectPath}
      </div>

      <div
        ref={listRef}
        data-spec-tree="true"
        role="tree"
        aria-label="Дерево спецификации"
        tabIndex={0}
        onFocus={() => setListFocused(true)}
        onBlur={() => setListFocused(false)}
        onKeyDown={handleListKeyDown}
        className={`min-h-0 flex-1 overflow-y-auto p-1.5 outline-none ${
          listFocused ? 'ring-1 ring-inset ring-blue-500/40' : ''
        }`}
      >
        {loading ? (
          <div className="flex items-center gap-2 px-2 py-3 text-xs text-slate-400">
            <Loader2 size={13} className="animate-spin" />
            Загрузка спецификации…
          </div>
        ) : error ? (
          <div className="px-2 py-3 text-xs text-red-300">{error}</div>
        ) : sections.length === 0 ? (
          <div className="px-2 py-3 text-xs leading-relaxed text-slate-400">
            В проекте нет папки <span className="font-mono text-slate-300">.spec</span> со
            спецификацией.
          </div>
        ) : visibleRows.length === 0 ? (
          <div className="px-2 py-3 text-xs text-slate-500">
            {searchActive ? 'Ничего не найдено' : 'Спецификация пуста'}
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            {visibleRows.map((row) => {
              if (row.kind === 'section') {
                const isExpanded = searchActive || expanded[row.section.name] !== false;
                const isCursor = row.key === cursor;
                const showCursor = isCursor && listFocused;
                const sectionLabel =
                  formatSpecDisplayName(row.section.name) || row.section.name;
                return (
                  <div
                    key={row.key}
                    ref={(node) => {
                      if (node) rowRefs.current.set(row.key, node);
                      else rowRefs.current.delete(row.key);
                    }}
                    role="treeitem"
                    aria-expanded={isExpanded}
                    data-spec-cursor={isCursor ? 'true' : undefined}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      listRef.current?.focus({ preventScroll: true });
                      setCursor(row.key);
                      if (!searchActive) toggleSection(row.section.name);
                    }}
                    className={`flex cursor-pointer select-none items-center gap-1.5 rounded px-2 py-1 text-[13px] transition ${
                      showCursor
                        ? 'bg-[#2e436e] text-white ring-1 ring-inset ring-blue-400/70'
                        : 'text-slate-200 hover:bg-white/5'
                    }`}
                  >
                    {isExpanded ? (
                      <ChevronDown size={14} className="shrink-0 text-slate-400" />
                    ) : (
                      <ChevronRight size={14} className="shrink-0 text-slate-400" />
                    )}
                    {isExpanded ? (
                      <FolderOpen size={14} className="shrink-0 text-blue-400" />
                    ) : (
                      <Folder size={14} className="shrink-0 text-blue-400" />
                    )}
                    <span className="min-w-0 flex-1 truncate font-semibold">{sectionLabel}</span>
                    <span className="shrink-0 rounded bg-white/5 px-1.5 text-[10px] tabular-nums text-slate-400">
                      {row.section.files.length}
                    </span>
                  </div>
                );
              }

              const isSelected = row.file.relativePath === selectedPath;
              const isCursor = row.key === cursor;
              const showCursor = isCursor && (listFocused || speedSearchOpen);
              return (
                <div
                  key={row.key}
                  ref={(node) => {
                    if (node) rowRefs.current.set(row.key, node);
                    else rowRefs.current.delete(row.key);
                  }}
                  role="treeitem"
                  aria-selected={isSelected}
                  data-spec-cursor={isCursor ? 'true' : undefined}
                  title={formatSpecPath(row.file.relativePath)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    listRef.current?.focus({ preventScroll: true });
                    setCursor(row.key);
                    void selectFile(row.file.relativePath);
                  }}
                  className={`relative ml-4 flex cursor-pointer select-none items-start gap-2 rounded py-1 pl-4 pr-2 text-left transition ${
                    isSelected
                      ? 'bg-[#314d82] text-white'
                      : showCursor
                        ? 'bg-[#2e436e] text-white'
                        : 'text-slate-300 hover:bg-white/5 hover:text-white'
                  } ${showCursor ? 'ring-1 ring-inset ring-blue-400/70' : ''}`}
                >
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute left-0 top-0 h-full w-px bg-slate-700/70"
                  />
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute left-0 top-4 h-px w-4 bg-slate-700/70"
                  />
                  <FileText
                    size={14}
                    className={`mt-0.5 shrink-0 ${
                      isCursor || isSelected ? 'text-blue-200' : 'text-blue-400/80'
                    }`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium leading-5">
                      <HighlightedText text={row.file.title} query={searchQuery} />
                    </span>
                    {row.file.description && (
                      <span className="block truncate text-[11px] leading-4 text-slate-500">
                        <HighlightedText text={row.file.description} query={searchQuery} />
                      </span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {speedSearchOpen && (
        <div
          data-spec-speed-search="true"
          className="flex shrink-0 items-center gap-1.5 border-t border-blue-500/60 bg-[#2b2d30] px-2 py-1.5"
        >
          <Search size={12} className="shrink-0 text-blue-400" />
          <input
            ref={speedSearchInputRef}
            value={speedSearch.query}
            onChange={(event) => updateSpeedSearchQuery(event.target.value)}
            onKeyDown={handleSpeedSearchKeyDown}
            onBlur={(event) => {
              const next = event.relatedTarget as HTMLElement | null;
              if (!next || !next.closest('[data-spec-speed-search="true"]')) {
                setSpeedSearch(null);
              }
            }}
            placeholder="Поиск по спецификации…"
            className="min-w-0 flex-1 bg-transparent text-xs text-slate-100 outline-none placeholder:text-slate-500"
          />
          <span className="shrink-0 text-[10px] tabular-nums text-slate-500">
            {speedSearch.query.trim() && speedSearchMatches.length > 0
              ? `${activeSpeedSearchIndex + 1}/${speedSearchMatches.length}`
              : ''}
          </span>
          <button
            type="button"
            title="Закрыть поиск (Esc)"
            aria-label="Закрыть поиск"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => closeSpeedSearch()}
            className="rounded p-0.5 text-slate-500 transition hover:bg-white/10 hover:text-white"
          >
            <X size={12} />
          </button>
        </div>
      )}

      <div
        title="↑↓ — навигация, Enter — открыть, ←/→ — свернуть/развернуть, F5 — обновить, Ctrl± — раскрыть/свернуть все, Shift+стрелки — прокрутка превью"
        className="shrink-0 truncate border-t border-black/20 px-2.5 py-1 text-[10px] text-slate-500"
      >
        ↑↓ — навигация · Enter — открыть · ←/→ — свернуть · F5 — обновить
      </div>
    </div>
  );
}
