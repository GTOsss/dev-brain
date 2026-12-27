import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Copy,
  Eye,
  FolderOpen,
  Loader2,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react';
import type { GitFileStatus, Project, ProjectEntry } from '@/shared/types';
import { useProjectsStore } from '@/modules/projects/store';
import {
  ROOT_PATH,
  useFileTreeStore,
  type DirectoryState,
} from '@/modules/projects/fileTreeStore';
import { joinProjectPath } from '@/modules/projects/utils';
import {
  buildDeletedVirtualTree,
  buildGitTreeLookup,
  resolveEntryGitStatus,
} from '@/modules/projects/gitTree';
import { FileTypeIcon } from '@/modules/projects/components/FileTypeIcon';

interface EntryTreeRow {
  kind: 'entry';
  entry: ProjectEntry;
  depth: number;
  isRoot: boolean;
  isGhost: boolean;
}

interface GitStatusVisual {
  textClass: string;
  strike: boolean;
}

const GIT_STATUS_LABELS: Record<GitFileStatus, string> = {
  modified: 'Изменён',
  added: 'Добавлен',
  deleted: 'Удалён',
  ignored: 'Игнорируется Git',
  conflict: 'Конфликт',
  renamed: 'Переименован',
};

function getGitStatusVisual(status: GitFileStatus | null): GitStatusVisual {
  switch (status) {
    case 'ignored':
      return { textClass: 'text-[#8b7d5c] hover:text-[#b3a178]', strike: false };
    case 'modified':
    case 'renamed':
      return { textClass: 'text-[#6ca4e8] hover:text-[#95c1f5]', strike: false };
    case 'added':
      return { textClass: 'text-[#62b55f] hover:text-[#8ad187]', strike: false };
    case 'deleted':
      return { textClass: 'text-[#8b9099] hover:text-[#a8adb6]', strike: true };
    case 'conflict':
      return { textClass: 'text-[#e06c75] hover:text-[#f08a92]', strike: false };
    default:
      return { textClass: 'text-slate-300 hover:text-white', strike: false };
  }
}

interface LoadingTreeRow {
  kind: 'loading';
  dirPath: string;
  depth: number;
}

interface ErrorTreeRow {
  kind: 'error';
  dirPath: string;
  depth: number;
  message: string;
}

type TreeRow = EntryTreeRow | LoadingTreeRow | ErrorTreeRow;

interface ContextMenuState {
  x: number;
  y: number;
  entry: ProjectEntry;
  isGhost: boolean;
}

interface MergedEntry {
  entry: ProjectEntry;
  isGhost: boolean;
}

function mergeDirectoryEntries(
  fsEntries: ProjectEntry[],
  deletedChildren: ProjectEntry[] | undefined,
): MergedEntry[] {
  const merged: MergedEntry[] = fsEntries.map((entry) => ({ entry, isGhost: false }));
  if (deletedChildren && deletedChildren.length > 0) {
    const existingPaths = new Set(fsEntries.map((entry) => entry.path));
    for (const entry of deletedChildren) {
      if (existingPaths.has(entry.path)) continue;
      merged.push({ entry, isGhost: true });
    }
  }
  merged.sort((a, b) => {
    if (a.entry.type !== b.entry.type) return a.entry.type === 'directory' ? -1 : 1;
    return a.entry.name.localeCompare(b.entry.name, undefined, {
      numeric: true,
      sensitivity: 'base',
    });
  });
  return merged;
}

function buildTreeRows(
  project: Project,
  directories: Record<string, DirectoryState>,
  expanded: Record<string, boolean>,
  deletedChildrenByDir: Map<string, ProjectEntry[]>,
): TreeRow[] {
  const rows: TreeRow[] = [
    {
      kind: 'entry',
      entry: { name: project.name, path: ROOT_PATH, type: 'directory' },
      depth: 0,
      isRoot: true,
      isGhost: false,
    },
  ];

  const appendChildren = (dirPath: string, depth: number, virtualDirectory: boolean) => {
    if (virtualDirectory) {
      const merged = mergeDirectoryEntries([], deletedChildrenByDir.get(dirPath));
      for (const { entry, isGhost } of merged) {
        rows.push({ kind: 'entry', entry, depth, isRoot: false, isGhost });
        if (entry.type === 'directory' && expanded[entry.path]) {
          appendChildren(entry.path, depth + 1, true);
        }
      }
      return;
    }

    const directory = directories[dirPath];
    if (!directory) {
      rows.push({ kind: 'loading', dirPath, depth });
      return;
    }
    if (!directory.loaded) {
      if (directory.error && !directory.loading) {
        rows.push({ kind: 'error', dirPath, depth, message: directory.error });
      } else {
        rows.push({ kind: 'loading', dirPath, depth });
      }
      return;
    }

    const merged = mergeDirectoryEntries(
      directory.entries,
      deletedChildrenByDir.get(dirPath),
    );
    for (const { entry, isGhost } of merged) {
      rows.push({ kind: 'entry', entry, depth, isRoot: false, isGhost });
      if (entry.type === 'directory' && expanded[entry.path]) {
        appendChildren(entry.path, depth + 1, isGhost);
      }
    }
  };

  if (expanded[ROOT_PATH]) appendChildren(ROOT_PATH, 1, false);
  return rows;
}

export function ProjectExplorer() {
  const {
    projects,
    activeProjectId,
    loading,
    error,
    pickAndOpenProject,
    removeProject,
    setActiveProject,
  } = useProjectsStore();
  const {
    directories,
    expanded,
    selectedPath,
    refreshing,
    gitEntries,
    loadDirectory,
    refresh,
    toggleDirectory,
    expandDirectory,
    collapseDirectory,
    collapseAll,
    selectEntry,
    openFile,
  } = useFileTreeStore();

  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null;

  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [treeFocused, setTreeFocused] = useState(false);

  const projectMenuRef = useRef<HTMLDivElement | null>(null);
  const treeRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const typeAheadRef = useRef<{ buffer: string; timer: number | null }>({
    buffer: '',
    timer: null,
  });

  useEffect(() => {
    useFileTreeStore.getState().init(activeProject ? activeProject.id : null);
  }, [activeProject]);

  useEffect(() => {
    if (!activeProject) return;
    const refreshSilently = () => {
      if (document.visibilityState !== 'visible') return;
      void useFileTreeStore.getState().refresh({ silent: true });
    };
    const intervalId = window.setInterval(refreshSilently, 4000);
    window.addEventListener('focus', refreshSilently);
    document.addEventListener('visibilitychange', refreshSilently);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', refreshSilently);
      document.removeEventListener('visibilitychange', refreshSilently);
    };
  }, [activeProject]);

  useEffect(() => {
    if (!projectMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!projectMenuRef.current?.contains(event.target as Node)) {
        setProjectMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setProjectMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [projectMenuOpen]);

  useEffect(() => {
    if (!contextMenu) return;
    const closeMenu = () => setContextMenu(null);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeMenu();
    };
    document.addEventListener('mousedown', closeMenu);
    document.addEventListener('contextmenu', closeMenu);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', closeMenu);
    window.addEventListener('resize', closeMenu);
    return () => {
      document.removeEventListener('mousedown', closeMenu);
      document.removeEventListener('contextmenu', closeMenu);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', closeMenu);
      window.removeEventListener('resize', closeMenu);
    };
  }, [contextMenu]);

  useEffect(
    () => () => {
      if (typeAheadRef.current.timer !== null) {
        window.clearTimeout(typeAheadRef.current.timer);
      }
    },
    [],
  );

  const gitLookup = useMemo(() => buildGitTreeLookup(gitEntries), [gitEntries]);
  const deletedTree = useMemo(() => buildDeletedVirtualTree(gitEntries), [gitEntries]);

  const treeRows = useMemo(
    () =>
      activeProject
        ? buildTreeRows(
            activeProject,
            directories,
            expanded,
            deletedTree.childrenByDir,
          )
        : [],
    [activeProject, directories, expanded, deletedTree],
  );

  const navigableRows = useMemo(
    () => treeRows.filter((row): row is EntryTreeRow => row.kind === 'entry'),
    [treeRows],
  );

  const selectTreeEntry = (entry: ProjectEntry, isGhost: boolean) => {
    selectEntry(
      entry,
      entry.type === 'file' && isGhost ? { openFile: false } : undefined,
    );
  };

  const toggleTreeDirectory = (entry: ProjectEntry, isGhost: boolean) => {
    toggleDirectory(entry.path, isGhost ? { skipLoad: true } : undefined);
  };

  const selectedIndex = useMemo(
    () => navigableRows.findIndex((row) => row.entry.path === selectedPath),
    [navigableRows, selectedPath],
  );

  const registerRow = useCallback((path: string, element: HTMLDivElement | null) => {
    if (element) rowRefs.current.set(path, element);
    else rowRefs.current.delete(path);
  }, []);

  const lastAutoScrolledSelectionRef = useRef<string | null>(null);

  useEffect(() => {
    if (selectedPath === null) {
      lastAutoScrolledSelectionRef.current = null;
      return;
    }
    const selectionKey = `${activeProjectId ?? ''}\u0000${selectedPath}`;
    const element = rowRefs.current.get(selectedPath);
    if (!element || lastAutoScrolledSelectionRef.current === selectionKey) return;
    lastAutoScrolledSelectionRef.current = selectionKey;
    element.scrollIntoView({ block: 'nearest' });
  }, [activeProjectId, selectedPath, treeRows]);

  const handleTreeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!activeProject) return;

    const current = selectedIndex >= 0 ? navigableRows[selectedIndex] : null;
    const key = event.key;

    if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
      event.preventDefault();
      if (navigableRows.length === 0) return;
      let nextIndex = 0;
      if (key === 'Home') {
        nextIndex = 0;
      } else if (key === 'End') {
        nextIndex = navigableRows.length - 1;
      } else if (!current) {
        nextIndex = key === 'ArrowDown' ? 0 : navigableRows.length - 1;
      } else {
        const delta = key === 'ArrowDown' ? 1 : -1;
        nextIndex = Math.min(
          navigableRows.length - 1,
          Math.max(0, selectedIndex + delta),
        );
      }
      const target = navigableRows[nextIndex];
      if (target) selectTreeEntry(target.entry, target.isGhost);
      return;
    }

    if (key === 'F5') {
      event.preventDefault();
      void refresh();
      return;
    }

    if (!current) return;
    const entry = current.entry;

    if (key === 'ArrowRight') {
      event.preventDefault();
      if (entry.type !== 'directory') return;
      if (!expanded[entry.path]) {
        expandDirectory(entry.path, current.isGhost ? { skipLoad: true } : undefined);
        return;
      }
      const nextRow = navigableRows[selectedIndex + 1];
      if (nextRow && nextRow.depth > current.depth) {
        selectTreeEntry(nextRow.entry, nextRow.isGhost);
      }
      return;
    }

    if (key === 'ArrowLeft') {
      event.preventDefault();
      if (entry.type === 'directory' && expanded[entry.path]) {
        collapseDirectory(entry.path);
        return;
      }
      if (entry.path === ROOT_PATH) return;
      const parent = entry.path.includes('/')
        ? entry.path.slice(0, entry.path.lastIndexOf('/'))
        : ROOT_PATH;
      const parentRow = navigableRows.find(
        (row) => row.entry.path === parent && row.entry.type === 'directory',
      );
      if (parentRow) selectTreeEntry(parentRow.entry, parentRow.isGhost);
      return;
    }

    if (key === 'Enter') {
      event.preventDefault();
      if (entry.type === 'directory') toggleTreeDirectory(entry, current.isGhost);
      else if (!current.isGhost) openFile(entry.path);
      return;
    }

    if (key === ' ' && entry.type === 'directory') {
      event.preventDefault();
      toggleTreeDirectory(entry, current.isGhost);
      return;
    }

    if (
      key.length === 1 &&
      key !== ' ' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      const typeAhead = typeAheadRef.current;
      typeAhead.buffer += key.toLowerCase();
      if (typeAhead.timer !== null) window.clearTimeout(typeAhead.timer);
      typeAhead.timer = window.setTimeout(() => {
        typeAhead.buffer = '';
        typeAhead.timer = null;
      }, 900);

      const query = typeAhead.buffer;
      const currentMatches = Boolean(
        current && current.entry.name.toLowerCase().startsWith(query),
      );
      const startIndex =
        selectedIndex >= 0 ? (currentMatches ? selectedIndex : selectedIndex + 1) : 0;
      for (let offset = 0; offset < navigableRows.length; offset += 1) {
        const row = navigableRows[(startIndex + offset) % navigableRows.length];
        if (row.entry.name.toLowerCase().startsWith(query)) {
          if (row.entry.path !== selectedPath) selectTreeEntry(row.entry, row.isGhost);
          break;
        }
      }
    }
  };

  const openContextMenu = (
    event: ReactMouseEvent,
    entry: ProjectEntry,
    isGhost: boolean,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    treeRef.current?.focus({ preventScroll: true });
    selectTreeEntry(entry, isGhost);

    const menuWidth = 240;
    const menuHeight = entry.type === 'file' ? 196 : 228;
    const x = Math.max(8, Math.min(event.clientX, window.innerWidth - menuWidth - 8));
    const y = Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight - 8));
    setContextMenu({ x, y, entry, isGhost });
  };

  const copyText = (text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
  };

  const menuItemClass =
    'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-slate-300 transition hover:bg-white/10 hover:text-white';

  const rootDirectory = directories[ROOT_PATH];
  const showRootEmpty = Boolean(
    activeProject &&
      rootDirectory?.loaded &&
      rootDirectory.entries.length === 0 &&
      (deletedTree.childrenByDir.get(ROOT_PATH)?.length ?? 0) === 0 &&
      expanded[ROOT_PATH],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-black/30 px-2">
        <div className="relative min-w-0 flex-1" ref={projectMenuRef}>
          <button
            type="button"
            title={activeProject ? `${activeProject.name}\n${activeProject.path}` : 'Проект'}
            aria-label="Проект"
            aria-expanded={projectMenuOpen}
            onClick={() => setProjectMenuOpen((open) => !open)}
            className="flex h-7 w-full min-w-0 items-center gap-1.5 rounded px-1.5 text-left text-xs font-medium text-slate-200 transition hover:bg-white/10 hover:text-white"
          >
            <FolderOpen size={14} className="shrink-0 text-blue-400" />
            <span className="min-w-0 flex-1 truncate">{activeProject?.name ?? 'Проект'}</span>
            <ChevronDown
              size={13}
              className={`shrink-0 text-slate-400 transition-transform ${
                projectMenuOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {projectMenuOpen && (
            <div className="absolute left-0 top-full z-30 mt-1 w-72 max-w-[80vw] rounded-lg border border-slate-700 bg-[#2b2d30] p-1.5 shadow-2xl">
              <div className="px-2 pb-1 pt-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Открытые проекты
              </div>
              <div className="flex max-h-64 flex-col gap-0.5 overflow-y-auto">
                {projects.map((project) => {
                  const active = project.id === activeProjectId;
                  return (
                    <div
                      key={project.id}
                      className={`group flex items-center gap-1 rounded-md ${
                        active ? 'bg-blue-600/20' : 'hover:bg-white/5'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setActiveProject(project.id);
                          setProjectMenuOpen(false);
                        }}
                        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left"
                      >
                        {active ? (
                          <Check size={13} className="shrink-0 text-blue-400" />
                        ) : (
                          <span className="w-[13px] shrink-0" />
                        )}
                        <span className="min-w-0 flex-1">
                          <span
                            className={`block truncate text-xs ${
                              active ? 'text-white' : 'text-slate-300'
                            }`}
                          >
                            {project.name}
                          </span>
                          <span
                            className="block truncate text-[10px] text-slate-500"
                            title={project.path}
                          >
                            {project.path}
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        title="Убрать проект из списка"
                        onClick={() => void removeProject(project.id)}
                        className="mr-1 rounded p-1 text-slate-500 opacity-0 transition hover:bg-white/10 hover:text-red-400 group-hover:opacity-100"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  );
                })}
                {projects.length === 0 && (
                  <div className="px-2 py-1.5 text-[11px] text-slate-500">
                    Проекты ещё не открыты
                  </div>
                )}
              </div>
              <div className="mt-1 border-t border-slate-700/60 pt-1">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => {
                    setProjectMenuOpen(false);
                    void pickAndOpenProject();
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-slate-300 transition hover:bg-white/5 hover:text-white disabled:cursor-default disabled:opacity-50"
                >
                  <Plus size={14} />
                  Открыть папку…
                </button>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          title="Свернуть всё"
          aria-label="Свернуть всё"
          onClick={() => collapseAll()}
          className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
        >
          <ChevronsDownUp size={14} />
        </button>
        <button
          type="button"
          title="Обновить дерево файлов (F5)"
          aria-label="Обновить дерево файлов"
          onClick={() => void refresh()}
          className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
        >
          <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
        </button>
      </div>

      {error && (
        <div className="shrink-0 border-b border-red-500/20 bg-red-950/30 px-3 py-1.5 text-xs text-red-300">
          {error}
        </div>
      )}

      {!activeProject ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          <div className="text-xs leading-relaxed text-slate-400">
            Проекты ещё не открыты. Откройте папку проекта, чтобы увидеть дерево файлов.
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void pickAndOpenProject()}
            className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500 disabled:cursor-default disabled:opacity-50"
          >
            <Plus size={13} />
            Открыть проект
          </button>
        </div>
      ) : (
        <div
          ref={treeRef}
          role="tree"
          aria-label="Файлы проекта"
          tabIndex={0}
          onKeyDown={handleTreeKeyDown}
          onFocus={() => setTreeFocused(true)}
          onBlur={() => setTreeFocused(false)}
          className="min-h-0 flex-1 overflow-auto py-1 outline-none"
        >
          {treeRows.map((row) => {
            if (row.kind === 'loading') {
              return (
                <div
                  key={`loading:${row.dirPath}`}
                  style={{ paddingLeft: row.depth * 14 + 20 }}
                  className="flex h-[24px] items-center gap-1.5 pr-2 text-[12px] text-slate-500"
                >
                  <Loader2 size={12} className="animate-spin" />
                  <span>Загрузка…</span>
                </div>
              );
            }

            if (row.kind === 'error') {
              return (
                <div
                  key={`error:${row.dirPath}`}
                  style={{ paddingLeft: row.depth * 14 + 4 }}
                  className="flex min-h-[24px] items-start gap-1.5 py-1 pr-2 text-[12px] text-red-300"
                >
                  <AlertCircle size={13} className="mt-px shrink-0 text-red-400" />
                  <span className="min-w-0 flex-1 break-words leading-4">{row.message}</span>
                  <button
                    type="button"
                    onClick={() => void loadDirectory(row.dirPath, { force: true })}
                    className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-blue-300 transition hover:bg-white/10 hover:text-blue-200"
                  >
                    Повторить
                  </button>
                </div>
              );
            }

            const { entry, depth, isRoot, isGhost } = row;
            const isDirectory = entry.type === 'directory';
            const isExpanded = isDirectory && Boolean(expanded[entry.path]);
            const isSelected = selectedPath === entry.path;
            const gitStatus = resolveEntryGitStatus(entry, isGhost, gitLookup);
            const statusVisual = getGitStatusVisual(gitStatus);
            const strikeThrough =
              statusVisual.strike && (entry.type === 'file' || isGhost);
            const fullPath = joinProjectPath(activeProject.path, entry.path);
            const title = gitStatus
              ? `${fullPath} — ${GIT_STATUS_LABELS[gitStatus]}`
              : fullPath;

            return (
              <div
                key={`entry:${entry.path || '__root__'}`}
                ref={(element) => registerRow(entry.path, element)}
                role="treeitem"
                aria-expanded={isDirectory ? isExpanded : undefined}
                aria-selected={isSelected}
                title={title}
                style={{ paddingLeft: depth * 14 + 4 }}
                onClick={() => {
                  treeRef.current?.focus({ preventScroll: true });
                  selectTreeEntry(entry, isGhost);
                }}
                onDoubleClick={() => {
                  if (isDirectory) toggleTreeDirectory(entry, isGhost);
                  else if (!isGhost) openFile(entry.path);
                }}
                onContextMenu={(event) => openContextMenu(event, entry, isGhost)}
                className={`group flex h-[24px] cursor-pointer select-none items-center gap-0.5 whitespace-nowrap pr-2 text-[13px] leading-none ${
                  isSelected
                    ? treeFocused
                      ? 'bg-[#2e436e] text-white'
                      : 'bg-[#393b40] text-slate-100'
                    : `${statusVisual.textClass} hover:bg-white/[0.055]`
                }`}
              >
                {isDirectory ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={isExpanded ? 'Свернуть' : 'Развернуть'}
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleTreeDirectory(entry, isGhost);
                    }}
                    onDoubleClick={(event) => event.stopPropagation()}
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-slate-400 transition hover:bg-white/10 hover:text-slate-100"
                  >
                    <ChevronRight
                      size={13}
                      className={`transition-transform duration-100 ${
                        isExpanded ? 'rotate-90' : ''
                      }`}
                    />
                  </button>
                ) : (
                  <span className="h-4 w-4 shrink-0" />
                )}
                <FileTypeIcon
                  name={entry.name}
                  type={entry.type}
                  expanded={isExpanded}
                  size={16}
                  className={`mx-0.5 shrink-0 ${isGhost ? 'opacity-60' : ''}`}
                />
                <span
                  className={`min-w-0 truncate pl-0.5 ${
                    isRoot ? 'font-medium' : ''
                  } ${strikeThrough ? 'line-through' : ''}`}
                >
                  {entry.name}
                </span>
              </div>
            );
          })}

          {showRootEmpty && (
            <div
              style={{ paddingLeft: 14 + 20 }}
              className="flex h-[24px] items-center text-[12px] italic text-slate-500"
            >
              Папка пуста
            </div>
          )}
        </div>
      )}

      {contextMenu && activeProject && (
        <div
          className="fixed z-50 w-60 rounded-lg border border-slate-700 bg-[#2b2d30] p-1.5 shadow-2xl"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onMouseDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
        >
          {contextMenu.entry.type === 'file' ? (
            contextMenu.isGhost ? (
              <div className="px-2 py-1.5 text-[11px] text-slate-500">
                Файл удалён в Git
              </div>
            ) : (
              <button
                type="button"
                className={menuItemClass}
                onClick={() => {
                  openFile(contextMenu.entry.path);
                  setContextMenu(null);
                }}
              >
                <Eye size={13} />
                Открыть
              </button>
            )
          ) : (
            <button
              type="button"
              className={menuItemClass}
              onClick={() => {
                toggleTreeDirectory(contextMenu.entry, contextMenu.isGhost);
                setContextMenu(null);
              }}
            >
              {expanded[contextMenu.entry.path] ? (
                <ChevronDown size={13} />
              ) : (
                <ChevronRight size={13} />
              )}
              {expanded[contextMenu.entry.path] ? 'Свернуть' : 'Развернуть'}
            </button>
          )}

          <button
            type="button"
            className={menuItemClass}
            onClick={() => {
              copyText(contextMenu.entry.path);
              setContextMenu(null);
            }}
          >
            <Copy size={13} />
            Копировать относительный путь
          </button>
          <button
            type="button"
            className={menuItemClass}
            onClick={() => {
              copyText(joinProjectPath(activeProject.path, contextMenu.entry.path));
              setContextMenu(null);
            }}
          >
            <Copy size={13} />
            Копировать полный путь
          </button>

          <div className="my-1 h-px bg-slate-700/70" />

          <button
            type="button"
            className={menuItemClass}
            onClick={() => {
              void refresh();
              setContextMenu(null);
            }}
          >
            <RefreshCw size={13} />
            Обновить
          </button>
          <button
            type="button"
            className={menuItemClass}
            onClick={() => {
              collapseAll();
              setContextMenu(null);
            }}
          >
            <ChevronsDownUp size={13} />
            Свернуть всё
          </button>
        </div>
      )}
    </div>
  );
}
