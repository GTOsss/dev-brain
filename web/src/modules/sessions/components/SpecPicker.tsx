import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  CornerDownLeft,
  FileText,
  Folder,
  FolderOpen,
  Loader2,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { api } from '@/shared/api/client';
import type {
  ProjectFileContent,
  ProjectSpecFile,
  ProjectSpecSection,
  ProjectSpecTree,
} from '@/shared/types';
import { formatSpecDisplayName, formatSpecPath } from '@/shared/specPaths';
import { getListPageStep, getPageTargetIndex } from '@/shared/ui/listKeyboard';
import { getTreeFoldAllShortcut } from '@/shared/ui/shortcuts';
import { MarkdownPreview } from '@/modules/editor/components/MarkdownPreview';
import { useWorkspaceStore } from '@/modules/workspace/store';

interface SpecPickerProps {
  projectId: string;
  projectPath: string;
  fullWidth?: boolean;
  /**
   * Пути внутри `.spec/` (`<раздел>/<файл>.md` для файла или `<раздел>` для
   * каталога), чипы которых сейчас есть в черновике композера.
   */
  selectedPaths: string[];
  /** Вставить пути `.spec/` в позицию последнего курсора композера. */
  onInsertPaths: (relativePaths: string[]) => void;
  /** Убрать чипы путей `.spec/` из черновика композера. */
  onRemovePaths: (relativePaths: string[]) => void;
}

interface SpeedSearchState {
  query: string;
  matchIndex: number;
}

interface SectionRow {
  kind: 'section';
  key: string;
  section: ProjectSpecSection;
}

interface FileRow {
  kind: 'file';
  key: string;
  section: ProjectSpecSection;
  file: ProjectSpecFile;
}

type SpecRow = SectionRow | FileRow;

function sectionKey(sectionName: string): string {
  return `section:${sectionName}`;
}

function fileKey(filePath: string): string {
  return `file:${filePath}`;
}

function focusComposerAtEnd() {
  const focus = () => {
    const editor = document.querySelector<HTMLElement>(
      '[data-session-composer="true"]',
    );
    if (!editor) return;
    editor.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  };
  window.requestAnimationFrame(() => {
    focus();
    window.requestAnimationFrame(focus);
  });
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

export function SpecPicker({
  projectId,
  projectPath,
  fullWidth = false,
  selectedPaths,
  onInsertPaths,
  onRemovePaths,
}: SpecPickerProps) {
  const [sections, setSections] = useState<ProjectSpecSection[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [cursor, setCursor] = useState<string | null>(null);
  const [listFocused, setListFocused] = useState(false);
  const [speedSearch, setSpeedSearch] = useState<SpeedSearchState | null>(null);
  const [activeFile, setActiveFile] = useState<ProjectSpecFile | null>(null);
  const [previewContent, setPreviewContent] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const speedSearchInputRef = useRef<HTMLInputElement | null>(null);
  const previewScrollRef = useRef<HTMLDivElement | null>(null);
  const speedSearchOpen = speedSearch !== null;
  const specPickerWidth = useWorkspaceStore((state) => state.specPickerWidth);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setActiveFile(null);
    api<ProjectSpecTree>(`/projects/${projectId}/spec`)
      .then((tree) => {
        if (cancelled) return;
        setSections(tree.sections);
        setExpanded({});
        const firstSectionWithFiles = tree.sections.find(
          (section) => section.files.length > 0,
        );
        const firstFile = firstSectionWithFiles?.files[0];
        setCursor(
          firstFile
            ? fileKey(firstFile.path)
            : tree.sections[0]
              ? sectionKey(tree.sections[0].name)
              : null,
        );
        setLoading(false);
      })
      .catch((loadError) => {
        if (cancelled) return;
        setSections([]);
        setError(
          loadError instanceof Error
            ? loadError.message
            : 'Не удалось загрузить спецификацию',
        );
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  useEffect(() => {
    if (loading) return;
    window.requestAnimationFrame(() => {
      listRef.current?.focus({ preventScroll: true });
    });
  }, [loading, projectId]);

  useEffect(() => {
    if (!speedSearchOpen) return;
    const input = speedSearchInputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    const length = input.value.length;
    input.setSelectionRange(length, length);
  }, [speedSearchOpen]);

  const allFileRows = useMemo<FileRow[]>(
    () =>
      sections.flatMap((section) =>
        section.files.map((file) => ({
          kind: 'file' as const,
          key: fileKey(file.path),
          section,
          file,
        })),
      ),
    [sections],
  );

  /** Ключ строки дерева → путь внутри `.spec/` для вставки в композер. */
  const relativePathByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const section of sections) {
      map.set(sectionKey(section.name), section.name);
      for (const file of section.files) {
        map.set(fileKey(file.path), file.relativePath);
      }
    }
    return map;
  }, [sections]);

  /** Отмеченные в дереве пункты определяются чипами, реально присутствующими в черновике. */
  const selectedKeySet = useMemo(() => {
    const set = new Set<string>();
    for (const relativePath of selectedPaths) {
      for (const [key, path] of relativePathByKey) {
        if (path === relativePath) {
          set.add(key);
          break;
        }
      }
    }
    return set;
  }, [selectedPaths, relativePathByKey]);

  // Курсор на файле — справа показываем его Markdown-превью.
  useEffect(() => {
    if (!cursor || !cursor.startsWith('file:')) return;
    const row = allFileRows.find((item) => item.key === cursor);
    if (row) setActiveFile(row.file);
  }, [cursor, allFileRows]);

  useEffect(() => {
    if (!activeFile) {
      setPreviewContent('');
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);
    api<ProjectFileContent>(
      `/projects/${projectId}/file?path=${encodeURIComponent(activeFile.path)}`,
    )
      .then((data) => {
        if (cancelled) return;
        setPreviewContent(data.binary || !data.content ? '' : data.content);
        setPreviewLoading(false);
      })
      .catch((loadError) => {
        if (cancelled) return;
        setPreviewContent('');
        setPreviewError(
          loadError instanceof Error
            ? loadError.message
            : 'Не удалось загрузить файл спецификации',
        );
        setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, activeFile]);

  const fileHaystack = (section: ProjectSpecSection, file: ProjectSpecFile) =>
    `${section.name} ${formatSpecDisplayName(section.name)} ${file.name} ${formatSpecDisplayName(file.name)} ${file.path} ${file.relativePath} ${file.title} ${file.description}`.toLowerCase();

  const findSpeedSearchMatches = (query: string): FileRow[] => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    return allFileRows.filter((row) =>
      fileHaystack(row.section, row.file).includes(needle),
    );
  };

  const speedSearchMatches = useMemo(() => {
    const query = speedSearch?.query ?? '';
    return findSpeedSearchMatches(query);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allFileRows, speedSearch?.query]);

  const searchActive = speedSearch !== null && speedSearch.query.trim().length > 0;

  const visibleRows = useMemo<SpecRow[]>(() => {
    const rows: SpecRow[] = [];
    if (searchActive) {
      const matchedBySection = new Map<string, FileRow[]>();
      for (const row of speedSearchMatches) {
        const list = matchedBySection.get(row.section.name) ?? [];
        list.push(row);
        matchedBySection.set(row.section.name, list);
      }
      for (const section of sections) {
        const files = matchedBySection.get(section.name);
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
          key: fileKey(file.path),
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
    const matches = findSpeedSearchMatches(initialKey);
    let matchIndex = 0;
    const currentFileIndex = allFileRows.findIndex((row) => row.key === cursor);
    if (currentFileIndex >= 0) {
      const currentMatch = matches.findIndex((row) => row.key === cursor);
      if (currentMatch >= 0) {
        matchIndex = currentMatch;
      } else {
        const after = matches.findIndex(
          (row) => allFileRows.findIndex((item) => item.key === row.key) > currentFileIndex,
        );
        matchIndex = after >= 0 ? after : 0;
      }
    }
    setSpeedSearch({ query: initialKey, matchIndex });
    const match = matches[matchIndex];
    if (match) setCursor(match.key);
  };

  const updateSpeedSearchQuery = (value: string) => {
    const matches = findSpeedSearchMatches(value);
    const currentMatch = matches.findIndex((row) => row.key === cursor);
    const matchIndex = currentMatch >= 0 ? currentMatch : 0;
    setSpeedSearch({ query: value, matchIndex });
    if (matches[matchIndex]) setCursor(matches[matchIndex].key);
  };

  const moveSpeedSearch = (delta: number) => {
    if (!speedSearch) return;
    const matches = findSpeedSearchMatches(speedSearch.query);
    if (matches.length === 0) return;
    const base = Math.min(Math.max(0, speedSearch.matchIndex), matches.length - 1);
    const matchIndex = (base + delta + matches.length) % matches.length;
    setSpeedSearch({ ...speedSearch, matchIndex });
    setCursor(matches[matchIndex].key);
  };

  const closeSpeedSearch = (refocusList = true) => {
    setSpeedSearch(null);
    if (refocusList) {
      window.requestAnimationFrame(() => listRef.current?.focus({ preventScroll: true }));
    }
  };

  const toggleSection = (section: ProjectSpecSection) => {
    setExpanded((previous) => ({
      ...previous,
      [section.name]: previous[section.name] === false,
    }));
  };

  const expandAllSections = () => {
    setExpanded({});
  };

  const collapseAllSections = () => {
    setExpanded(
      Object.fromEntries(sections.map((section) => [section.name, false])),
    );
  };

  /** Space / Ctrl+клик: вставить чип в позицию курсора или убрать его из черновика. */
  const toggleRowSelection = (row: SpecRow) => {
    const relativePath = relativePathByKey.get(row.key);
    if (!relativePath) return;
    if (selectedKeySet.has(row.key)) onRemovePaths([relativePath]);
    else onInsertPaths([relativePath]);
  };

  /** Enter / кнопка «Вставить» / Speed Search: вставить путь в позицию последнего курсора. */
  const insertRowKey = (key: string) => {
    const relativePath = relativePathByKey.get(key);
    if (relativePath) onInsertPaths([relativePath]);
    setSpeedSearch(null);
    setCursor(key);
    window.requestAnimationFrame(() => listRef.current?.focus({ preventScroll: true }));
  };

  /** Подставляет путь `/.spec/...` в композер в позицию курсора (превью остаётся открытым). */
  const chooseFile = (file: ProjectSpecFile) => {
    insertRowKey(fileKey(file.path));
  };

  /** Подставляет путь каталога `/.spec/<раздел>` в композер (раскрытие — только ←/→). */
  const chooseSection = (section: ProjectSpecSection) => {
    insertRowKey(sectionKey(section.name));
  };

  const moveCursorTo = (target: SpecRow | undefined) => {
    if (!target) return;
    setCursor(target.key);
  };

  /**
   * Shift+стрелки / Shift+PageUp/PageDown в обзорщике прокручивают Markdown-превью
   * («саму спеку»), а не перемещают курсор по дереву.
   */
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
    const scroller = previewScrollRef.current;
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
    const currentIndex = cursor
      ? visibleRows.findIndex((row) => row.key === cursor)
      : -1;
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
        nextIndex = Math.min(
          visibleRows.length - 1,
          Math.max(0, currentIndex + delta),
        );
      }
      moveCursorTo(visibleRows[nextIndex]);
      return;
    }

    if (key === 'ArrowRight') {
      if (!currentRow) return;
      event.preventDefault();
      if (currentRow.kind === 'section') {
        if (expanded[currentRow.section.name] === false) {
          toggleSection(currentRow.section);
          return;
        }
        const nextRow = visibleRows[currentIndex + 1];
        if (nextRow?.kind === 'file' && nextRow.section.name === currentRow.section.name) {
          moveCursorTo(nextRow);
        }
      }
      return;
    }

    if (key === 'ArrowLeft') {
      if (!currentRow) return;
      event.preventDefault();
      if (currentRow.kind === 'section') {
        if (expanded[currentRow.section.name] !== false) {
          toggleSection(currentRow.section);
        }
        return;
      }
      const parentRow = visibleRows.find(
        (row) =>
          row.kind === 'section' && row.section.name === currentRow.section.name,
      );
      if (parentRow) moveCursorTo(parentRow);
      return;
    }

    if (key === ' ') {
      if (!currentRow) return;
      event.preventDefault();
      event.stopPropagation();
      // WebStorm-логика множественного выбора: Space отмечает/снимает фокусный
      // пункт (файл или каталог), сохраняя уже отмеченные другие.
      toggleRowSelection(currentRow);
      return;
    }

    if (key === 'Enter') {
      if (!currentRow) return;
      event.preventDefault();
      event.stopPropagation();
      if (currentRow.kind === 'file') {
        chooseFile(currentRow.file);
      } else {
        // Enter на разделе подставляет путь каталога в композер (одиночный выбор);
        // раскрытие/сворачивание раздела — стрелками ←/→ или кликом.
        chooseSection(currentRow.section);
      }
      return;
    }

    if (
      key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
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
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      const index = activeSpeedSearchIndex >= 0 ? activeSpeedSearchIndex : 0;
      const match = speedSearchMatches[index];
      if (match) chooseFile(match.file);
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
    const isMod = event.ctrlKey || event.metaKey;

    // WebStorm-логика дерева: Ctrl/Cmd+Numpad ± или Ctrl/Cmd+=/- — раскрыть/свернуть все разделы.
    const treeFold = getTreeFoldAllShortcut(event.nativeEvent);
    if (treeFold) {
      event.preventDefault();
      event.stopPropagation();
      if (treeFold === 'expand-all') expandAllSections();
      else collapseAllSections();
      return;
    }

    if (event.key === 'Tab' && !isMod && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) {
        listRef.current?.focus({ preventScroll: true });
      } else {
        focusComposerAtEnd();
      }
    }
  };

  const query = speedSearch?.query ?? '';
  const searchQuery = searchActive ? query : '';

  return (
    <div
      data-spec-picker-root="true"
      className="flex min-h-0 flex-1 flex-col overflow-hidden p-2"
      onKeyDown={handleRootKeyDown}
    >
      <div
        className={`mx-auto flex min-h-0 w-full flex-1 overflow-hidden rounded-lg border border-slate-700/60 bg-[#2b2d30] ${
          fullWidth ? 'max-w-none' : 'max-w-6xl'
        }`}
      >
        <div
          style={{ width: specPickerWidth }}
          className="flex min-h-0 shrink-0 flex-col border-r border-black/30 bg-[#2b2d30]"
        >
          <div className="flex shrink-0 items-center gap-1.5 border-b border-black/30 px-2 py-1.5">
            <Sparkles size={12} className="shrink-0 text-blue-400" />
            <span className="min-w-0 flex-1 truncate text-[11px] font-semibold uppercase tracking-wide text-slate-200">
              Спецификация проекта
            </span>
            <span
              title="Ctrl+Num+ / Ctrl+= — раскрыть все разделы, Ctrl+Num− / Ctrl+- — свернуть; Ctrl+Shift+Alt+←/→ — ширина оглавления"
              className="shrink-0 rounded bg-white/5 px-1 font-mono text-[9px] leading-4 text-slate-500"
            >
              Ctrl+±
            </span>
          </div>
          <div
            title={projectPath}
            className="shrink-0 truncate border-b border-black/20 px-2 py-0.5 font-mono text-[9px] text-slate-500"
          >
            {projectPath}
          </div>

          <div
            ref={listRef}
            data-spec-picker="true"
            role="tree"
            aria-label="Спецификация проекта"
            aria-multiselectable="true"
            tabIndex={0}
            onFocus={() => setListFocused(true)}
            onBlur={() => setListFocused(false)}
            onKeyDown={handleListKeyDown}
            className={`min-h-0 flex-1 overflow-y-auto p-1 outline-none ${
              listFocused ? 'ring-1 ring-inset ring-blue-500/40' : ''
            }`}
          >
            {loading ? (
              <div className="flex items-center gap-1.5 px-2 py-3 text-[11px] text-slate-400">
                <Loader2 size={12} className="animate-spin" />
                Загрузка спецификации…
              </div>
            ) : error ? (
              <div className="px-2 py-3 text-[11px] text-red-300">{error}</div>
            ) : sections.length === 0 ? (
              <div className="px-2 py-3 text-[11px] leading-relaxed text-slate-400">
                В проекте нет папки <span className="font-mono text-slate-300">spec</span> со
                спецификацией.
              </div>
            ) : visibleRows.length === 0 ? (
              <div className="px-2 py-3 text-[11px] text-slate-500">
                {searchActive ? 'Ничего не найдено' : 'Спецификация пуста'}
              </div>
            ) : (
              <div className="flex flex-col">
                {visibleRows.map((row) => {
                  if (row.kind === 'section') {
                    const isExpanded =
                      searchActive || expanded[row.section.name] !== false;
                    const isCursor = row.key === cursor;
                    const isSelected = selectedKeySet.has(row.key);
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
                        aria-selected={isSelected}
                        data-spec-cursor={isCursor ? 'true' : undefined}
                        data-spec-selected={isSelected ? 'true' : undefined}
                        title={sectionLabel}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={(event) => {
                          listRef.current?.focus({ preventScroll: true });
                          setCursor(row.key);
                          if (event.ctrlKey || event.metaKey) {
                            // Ctrl/Cmd+клик — добавить/убрать раздел из выбора без раскрытия.
                            toggleRowSelection(row);
                            return;
                          }
                          if (!searchActive) toggleSection(row.section);
                        }}
                        className={`flex cursor-pointer select-none items-center gap-1 rounded px-1.5 py-0.5 text-[11px] transition ${
                          isSelected
                            ? 'bg-[#314d82] text-white'
                            : showCursor
                              ? 'bg-[#2e436e] text-white'
                              : 'text-slate-200 hover:bg-white/5'
                        } ${showCursor ? 'ring-1 ring-inset ring-blue-400/70' : ''}`}
                      >
                        {isExpanded ? (
                          <ChevronDown size={12} className="shrink-0 text-slate-400" />
                        ) : (
                          <ChevronRight size={12} className="shrink-0 text-slate-400" />
                        )}
                        {isExpanded ? (
                          <FolderOpen size={12} className="shrink-0 text-blue-400" />
                        ) : (
                          <Folder size={12} className="shrink-0 text-blue-400" />
                        )}
                        <span className="min-w-0 flex-1 truncate font-semibold">
                          {sectionLabel}
                        </span>
                        {isSelected && (
                          <Check size={11} className="shrink-0 text-emerald-300" />
                        )}
                        <span className="shrink-0 rounded bg-white/5 px-1 text-[9px] tabular-nums text-slate-400">
                          {row.section.files.length}
                        </span>
                      </div>
                    );
                  }

                  const isCursor = row.key === cursor;
                  const isSelected = selectedKeySet.has(row.key);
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
                      data-spec-selected={isSelected ? 'true' : undefined}
                      title={formatSpecPath(row.file.relativePath)}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={(event) => {
                        listRef.current?.focus({ preventScroll: true });
                        setCursor(row.key);
                        if (event.ctrlKey || event.metaKey) {
                          // Ctrl/Cmd+клик — добавить/убрать файл из выбора.
                          toggleRowSelection(row);
                        }
                      }}
                      className={`relative ml-3 flex cursor-pointer select-none items-center gap-1.5 rounded py-0.5 pl-4 pr-1.5 text-left transition ${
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
                        className="pointer-events-none absolute left-0 top-1/2 h-px w-3 bg-slate-700/70"
                      />
                      <FileText
                        size={12}
                        className={`shrink-0 ${
                          isCursor || isSelected ? 'text-blue-300' : 'text-blue-400/80'
                        }`}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[11px] font-medium leading-4">
                          <HighlightedText text={row.file.title} query={searchQuery} />
                        </span>
                        {row.file.description && (
                          <span className="block truncate text-[10px] leading-4 text-slate-500">
                            <HighlightedText
                              text={row.file.description}
                              query={searchQuery}
                            />
                          </span>
                        )}
                      </span>
                      {isSelected && (
                        <Check size={11} className="shrink-0 text-emerald-300" />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {speedSearchOpen && (
            <div
              data-spec-speed-search="true"
              className="flex shrink-0 items-center gap-1 border-t border-blue-500/60 bg-[#2b2d30] px-1.5 py-1"
            >
              <Search size={11} className="shrink-0 text-blue-400" />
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
                className="min-w-0 flex-1 bg-transparent text-[11px] text-slate-100 outline-none placeholder:text-slate-500"
              />
              <span className="shrink-0 text-[9px] tabular-nums text-slate-500">
                {speedSearch.query.trim()
                  ? speedSearchMatches.length > 0
                    ? `${activeSpeedSearchIndex + 1}/${speedSearchMatches.length}`
                    : 'нет'
                  : ''}
              </span>
              <button
                type="button"
                title="Очистить и закрыть (Esc)"
                aria-label="Закрыть поиск"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => closeSpeedSearch()}
                className="rounded p-0.5 text-slate-500 transition hover:bg-white/10 hover:text-white"
              >
                <X size={11} />
              </button>
            </div>
          )}

          <div
            title="↑↓/Ctrl+↑↓ — фокус, Space — вставить/убрать чип в позиции курсора, Enter — вставить в позицию курсора, ←/→ — свернуть/развернуть, Tab — в чат, Shift+Tab — назад, Shift+стрелки — прокрутка превью, Ctrl+Shift+Alt+←/→ — ширина"
            className="shrink-0 truncate border-t border-black/20 px-2 py-0.5 text-[9px] text-slate-500"
          >
            ↑↓/Ctrl+↑↓ — фокус · Space — вставить/убрать · Enter — вставить · ←/→ — свернуть
          </div>
        </div>

        <div
          data-spec-preview="true"
          className="flex min-h-0 min-w-0 flex-1 flex-col bg-[#1d1d26]"
        >
          {activeFile ? (
            <>
              <div className="flex shrink-0 items-center gap-1.5 border-b border-black/30 bg-[#2b2d30] px-2.5 py-1">
                <FileText size={12} className="shrink-0 text-blue-400" />
                <span className="min-w-0 truncate text-[11px] font-medium text-slate-200">
                  {activeFile.title}
                </span>
                <span
                  title={activeFile.relativePath}
                  className="min-w-0 flex-1 truncate font-mono text-[9px] text-slate-500"
                >
                  {formatSpecPath(activeFile.relativePath)}
                </span>
                <button
                  type="button"
                  title="Подставить путь файла в композер (Enter)"
                  onClick={() => chooseFile(activeFile)}
                  className="flex shrink-0 items-center gap-1 rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300 transition hover:border-blue-500/60 hover:bg-blue-600/20 hover:text-white"
                >
                  <CornerDownLeft size={10} />
                  Вставить
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-hidden">
                {previewLoading ? (
                  <div className="flex h-full items-center justify-center gap-1.5 text-[11px] text-slate-500">
                    <Loader2 size={12} className="animate-spin" />
                    Загрузка…
                  </div>
                ) : previewError ? (
                  <div className="px-4 py-4 text-[11px] text-red-300">{previewError}</div>
                ) : (
                  <MarkdownPreview
                    key={activeFile.path}
                    content={previewContent}
                    scrollContainerRef={previewScrollRef}
                  />
                )}
              </div>
            </>
          ) : (
            <div className="flex h-full items-center justify-center px-4 text-center text-[11px] text-slate-500">
              Выберите файл в оглавлении слева, чтобы посмотреть его спецификацию.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
