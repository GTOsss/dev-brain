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
  FilePlus,
  FolderOpen,
  FolderPlus,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type { Project, ProjectEntry } from '@/shared/types';
import {
  getListPageStep,
  getPageTargetIndex,
} from '@/shared/ui/listKeyboard';
import {
  GIT_ROLLBACK_SHORTCUT,
  isStageToIndexShortcut,
} from '@/shared/ui/shortcuts';
import { useProjectsStore } from '@/modules/projects/store';
import {
  ROOT_PATH,
  useFileTreeStore,
  type DirectoryState,
} from '@/modules/projects/fileTreeStore';
import { joinProjectPath } from '@/modules/projects/utils';
import { GIT_STATUS_LABELS, getGitStatusVisual } from '@/modules/git/status';
import {
  buildDeletedVirtualTree,
  buildGitTreeLookup,
  resolveEntryGitStatus,
} from '@/modules/projects/gitTree';
import { FileTypeIcon } from '@/modules/projects/components/FileTypeIcon';
import { FolderPickerDialog } from '@/modules/projects/components/FolderPickerDialog';
import { useEditorStore } from '@/modules/editor/store';
import { documentService } from '@/modules/editor/documents/documentService';
import { useGitCommitStore } from '@/modules/git/store';
import { useGitRollbackStore } from '@/modules/git/rollbackStore';
import { collectRollbackPaths } from '@/modules/git/rollbackTargets';

interface EntryTreeRow {
  kind: 'entry';
  entry: ProjectEntry;
  depth: number;
  isRoot: boolean;
  isGhost: boolean;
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
  viaKeyboard: boolean;
}

interface MergedEntry {
  entry: ProjectEntry;
  isGhost: boolean;
}

type CreateKind = 'file' | 'directory';

interface CreateMenuState {
  x: number;
  y: number;
  baseDir: string;
}

interface CreateDialogState {
  kind: CreateKind;
  baseDir: string;
}

interface RenameDialogState {
  entry: ProjectEntry;
  isGhost: boolean;
}

interface SpeedSearchState {
  query: string;
  matchIndex: number;
}

interface StageNotice {
  type: 'success' | 'warning' | 'error';
  text: string;
}

function parentDirOf(relativePath: string): string {
  const index = relativePath.lastIndexOf('/');
  return index === -1 ? ROOT_PATH : relativePath.slice(0, index);
}

/**
 * Нормализует введённый пользователем путь (как в WebStorm):
 * поддерживает вложенные папки через / и \ , схлопывает пустые сегменты и .,
 * а .. применяет к уже набранному пути (с проверкой выхода за корень проекта).
 */
function normalizeCreatePath(baseDir: string, rawInput: string): string {
  let input = rawInput.trim().replace(/\\/g, '/');
  let base = baseDir;
  if (input.startsWith('/')) {
    base = '';
    input = input.replace(/^\/+/, '');
  }
  const combined = base ? `${base}/${input}` : input;
  const parts = combined.split('/');
  const result: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (result.length === 0) throw new Error('Путь выходит за пределы проекта');
      result.pop();
      continue;
    }
    result.push(part);
  }
  return result.join('/');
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
    openProject,
    removeProject,
    setActiveProject,
  } = useProjectsStore();
  const {
    directories,
    expanded,
    selectedPath,
    selectedType,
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
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [treeFocused, setTreeFocused] = useState(false);
  const [speedSearch, setSpeedSearch] = useState<SpeedSearchState | null>(null);
  const [createMenu, setCreateMenu] = useState<CreateMenuState | null>(null);
  const [createDialog, setCreateDialog] = useState<CreateDialogState | null>(null);
  const [createName, setCreateName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [renameDialog, setRenameDialog] = useState<RenameDialogState | null>(null);
  const [renameName, setRenameName] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [deleteDialog, setDeleteDialog] = useState<RenameDialogState | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [staging, setStaging] = useState(false);
  const [stageNotice, setStageNotice] = useState<StageNotice | null>(null);

  const projectMenuRef = useRef<HTMLDivElement | null>(null);
  const treeRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const speedSearchInputRef = useRef<HTMLInputElement | null>(null);
  const createMenuRef = useRef<HTMLDivElement | null>(null);
  const createMenuFirstRef = useRef<HTMLButtonElement | null>(null);
  const createMenuSecondRef = useRef<HTMLButtonElement | null>(null);
  const createInputRef = useRef<HTMLInputElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const stageNoticeTimerRef = useRef<number | null>(null);
  const speedSearchOpen = speedSearch !== null;

  useEffect(
    () => () => {
      if (stageNoticeTimerRef.current !== null) {
        window.clearTimeout(stageNoticeTimerRef.current);
      }
    },
    [],
  );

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
    const handleContextMenu = (event: MouseEvent) => {
      // Нативное событие contextmenu может прийти с задержкой (например, после
      // отпускания клавиши ContextMenu уже на пункте нашего меню) — не закрываем его.
      if (contextMenuRef.current?.contains(event.target as Node)) return;
      closeMenu();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeMenu();
    };
    document.addEventListener('mousedown', closeMenu);
    document.addEventListener('contextmenu', handleContextMenu);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', closeMenu);
    window.addEventListener('resize', closeMenu);
    const frame = contextMenu.viaKeyboard
      ? window.requestAnimationFrame(() => {
          const firstItem =
            contextMenuRef.current?.querySelector<HTMLButtonElement>(
              'button:not(:disabled)',
            );
          firstItem?.focus({ preventScroll: true });
        })
      : null;
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      document.removeEventListener('mousedown', closeMenu);
      document.removeEventListener('contextmenu', handleContextMenu);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', closeMenu);
      window.removeEventListener('resize', closeMenu);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!createMenu) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!createMenuRef.current?.contains(event.target as Node)) {
        setCreateMenu(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setCreateMenu(null);
        treeRef.current?.focus({ preventScroll: true });
      }
    };
    const handleWindowBlur = () => setCreateMenu(null);
    const handleResize = () => setCreateMenu(null);
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('resize', handleResize);
    const frame = window.requestAnimationFrame(() => createMenuFirstRef.current?.focus());
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('resize', handleResize);
    };
  }, [createMenu]);

  useEffect(() => {
    if (!createDialog) return;
    const frame = window.requestAnimationFrame(() => {
      createInputRef.current?.focus();
      createInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [createDialog]);

  useEffect(() => {
    if (!renameDialog) return;
    const frame = window.requestAnimationFrame(() => {
      const input = renameInputRef.current;
      if (!input) return;
      input.focus();
      const name = renameDialog.entry.name;
      const dot = renameDialog.entry.type === 'file' ? name.lastIndexOf('.') : -1;
      input.setSelectionRange(0, dot > 0 ? dot : name.length);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [renameDialog]);

  useEffect(() => {
    if (!speedSearchOpen) return;
    const input = speedSearchInputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    const length = input.value.length;
    input.setSelectionRange(length, length);
  }, [speedSearchOpen]);

  useEffect(() => {
    const onFocusExplorer = () => {
      const currentSelected = useFileTreeStore.getState().selectedPath;
      window.requestAnimationFrame(() => {
        if (currentSelected !== null) {
          rowRefs.current.get(currentSelected)?.scrollIntoView({ block: 'nearest' });
        }
        treeRef.current?.focus({ preventScroll: true });
      });
    };
    window.addEventListener('dev-brain:focus-explorer', onFocusExplorer);
    return () => window.removeEventListener('dev-brain:focus-explorer', onFocusExplorer);
  }, []);

  const gitLookup = useMemo(() => buildGitTreeLookup(gitEntries), [gitEntries]);
  const deletedTree = useMemo(() => buildDeletedVirtualTree(gitEntries), [gitEntries]);
  const contextMenuRollbackPaths = useMemo(() => {
    if (!contextMenu) return [];
    return collectRollbackPaths(gitEntries, {
      path: contextMenu.entry.path,
      kind: contextMenu.entry.type === 'file' ? 'file' : 'directory',
    });
  }, [contextMenu, gitEntries]);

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

  const selectTreeEntry = (
    entry: ProjectEntry,
    isGhost: boolean,
    options?: { openFile?: boolean },
  ) => {
    selectEntry(
      entry,
      options ?? (entry.type === 'file' && isGhost ? { openFile: false } : undefined),
    );
  };

  const toggleTreeDirectory = (entry: ProjectEntry, isGhost: boolean) => {
    toggleDirectory(entry.path, isGhost ? { skipLoad: true } : undefined);
  };

  const selectedIndex = useMemo(
    () => navigableRows.findIndex((row) => row.entry.path === selectedPath),
    [navigableRows, selectedPath],
  );

  /* ------------------------- Speed Search (как в WebStorm) ------------------------- */

  const speedSearchMatches = useMemo(() => {
    const query = speedSearch?.query.trim().toLowerCase() ?? '';
    if (!query) return [];
    return navigableRows.filter(
      (row) =>
        !row.isRoot &&
        !row.isGhost &&
        row.entry.name.toLowerCase().includes(query),
    );
  }, [navigableRows, speedSearch?.query]);

  const findSpeedSearchMatches = (query: string) => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    return navigableRows.filter(
      (row) =>
        !row.isRoot &&
        !row.isGhost &&
        row.entry.name.toLowerCase().includes(needle),
    );
  };

  const selectSpeedSearchMatch = (match: EntryTreeRow) => {
    selectEntry(match.entry, { openFile: false });
  };

  const startSpeedSearch = (initialKey: string) => {
    const matches = findSpeedSearchMatches(initialKey);
    let matchIndex = 0;
    if (selectedIndex >= 0) {
      const currentMatch = matches.findIndex((row) => row.entry.path === selectedPath);
      if (currentMatch >= 0) {
        matchIndex = currentMatch;
      } else {
        const after = matches.findIndex((row) => navigableRows.indexOf(row) > selectedIndex);
        matchIndex = after >= 0 ? after : 0;
      }
    }
    setSpeedSearch({ query: initialKey, matchIndex });
    const match = matches[matchIndex];
    if (match) selectSpeedSearchMatch(match);
  };

  const updateSpeedSearchQuery = (value: string) => {
    const matches = findSpeedSearchMatches(value);
    const currentMatch = matches.findIndex((row) => row.entry.path === selectedPath);
    const matchIndex = currentMatch >= 0 ? currentMatch : 0;
    setSpeedSearch({ query: value, matchIndex });
    if (matches[matchIndex]) selectSpeedSearchMatch(matches[matchIndex]);
  };

  const moveSpeedSearch = (delta: number) => {
    if (!speedSearch) return;
    const matches = findSpeedSearchMatches(speedSearch.query);
    if (matches.length === 0) return;
    const base = Math.min(Math.max(0, speedSearch.matchIndex), matches.length - 1);
    const matchIndex = (base + delta + matches.length) % matches.length;
    setSpeedSearch({ ...speedSearch, matchIndex });
    selectSpeedSearchMatch(matches[matchIndex]);
  };

  const closeSpeedSearch = (refocusTree = true) => {
    setSpeedSearch(null);
    if (refocusTree) {
      window.requestAnimationFrame(() => treeRef.current?.focus({ preventScroll: true }));
    }
  };

  const activeSpeedSearchIndex =
    speedSearch && speedSearchMatches.length > 0
      ? Math.min(Math.max(0, speedSearch.matchIndex), speedSearchMatches.length - 1)
      : -1;

  const renderEntryName = (name: string, isSearchable: boolean) => {
    if (!isSearchable || !speedSearch) return name;
    const query = speedSearch.query.trim();
    if (!query) return name;
    const index = name.toLowerCase().indexOf(query.toLowerCase());
    if (index === -1) return name;
    return (
      <>
        {name.slice(0, index)}
        <span className="rounded-sm bg-blue-500/50 text-white">
          {name.slice(index, index + query.length)}
        </span>
        {name.slice(index + query.length)}
      </>
    );
  };

  /* --------------------------- Создание файлов (Alt+Insert) --------------------------- */

  const baseDirForEntry = (entry: ProjectEntry | null) => {
    if (!entry) return ROOT_PATH;
    if (entry.type === 'directory') return entry.path;
    return parentDirOf(entry.path);
  };

  const openCreateMenu = (baseDir: string, x?: number, y?: number) => {
    setContextMenu(null);
    let positionX = x;
    let positionY = y;
    if (positionX === undefined || positionY === undefined) {
      const selectedElement = selectedPath !== null ? rowRefs.current.get(selectedPath) : null;
      if (selectedElement) {
        const rect = selectedElement.getBoundingClientRect();
        positionX = rect.left + 20;
        positionY = rect.bottom + 2;
      } else {
        const rect = treeRef.current?.getBoundingClientRect();
        positionX = (rect?.left ?? 8) + 16;
        positionY = (rect?.top ?? 8) + 40;
      }
    }
    const menuWidth = 230;
    const menuHeight = 96;
    setCreateMenu({
      x: Math.max(8, Math.min(positionX, window.innerWidth - menuWidth - 8)),
      y: Math.max(8, Math.min(positionY, window.innerHeight - menuHeight - 8)),
      baseDir,
    });
  };

  const startCreate = (kind: CreateKind, baseDir: string) => {
    setCreateMenu(null);
    setContextMenu(null);
    setCreateDialog({ kind, baseDir });
    setCreateName('');
    setCreateError(null);
  };

  const closeCreateDialog = () => {
    if (creating) return;
    setCreateDialog(null);
    setCreateName('');
    setCreateError(null);
    window.requestAnimationFrame(() => treeRef.current?.focus({ preventScroll: true }));
  };

  const submitCreate = async () => {
    if (!createDialog || creating) return;
    const raw = createName.trim();
    if (!raw) {
      setCreateError('Введите имя файла или папки');
      return;
    }
    let targetPath: string;
    try {
      targetPath = normalizeCreatePath(createDialog.baseDir, raw);
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : 'Некорректный путь');
      return;
    }
    if (!targetPath) {
      setCreateError('Введите имя файла или папки');
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const createdPath = await useFileTreeStore
        .getState()
        .createEntry(targetPath, createDialog.kind);
      if (createDialog.kind === 'file') {
        useFileTreeStore.getState().openFile(createdPath);
      } else {
        useFileTreeStore.getState().expandDirectory(createdPath);
        window.requestAnimationFrame(() => treeRef.current?.focus({ preventScroll: true }));
      }
      setCreateDialog(null);
      setCreateName('');
      setCreateError(null);
    } catch (error) {
      setCreateError(
        error instanceof Error ? error.message : 'Не удалось создать элемент',
      );
    } finally {
      setCreating(false);
    }
  };

  const openRenameDialog = (entry: ProjectEntry, isGhost: boolean) => {
    if (entry.path === ROOT_PATH || isGhost) return;
    setContextMenu(null);
    setRenameDialog({ entry, isGhost });
    setRenameName(entry.name);
    setRenameError(null);
  };

  const closeRenameDialog = () => {
    if (renaming) return;
    setRenameDialog(null);
    setRenameName('');
    setRenameError(null);
    window.requestAnimationFrame(() => treeRef.current?.focus({ preventScroll: true }));
  };

  const submitRename = async () => {
    if (!renameDialog || renaming) return;
    const nextName = renameName.trim();
    if (!nextName) {
      setRenameError('Введите имя');
      return;
    }
    if (/[\\/]/.test(nextName) || nextName === '.' || nextName === '..') {
      setRenameError('Имя не должно содержать / \\ и не может быть . или ..');
      return;
    }
    if (nextName === renameDialog.entry.name) {
      closeRenameDialog();
      return;
    }
    const parent = parentDirOf(renameDialog.entry.path);
    const nextPath = parent ? `${parent}/${nextName}` : nextName;
    setRenaming(true);
    setRenameError(null);
    try {
      await useFileTreeStore.getState().renameEntry(renameDialog.entry.path, nextPath, {
        onRenamed: async (from, to) => {
          await documentService.renamePath(from, to);
        },
      });
      setRenameDialog(null);
      setRenameName('');
      setRenameError(null);
      window.requestAnimationFrame(() => treeRef.current?.focus({ preventScroll: true }));
    } catch (error) {
      setRenameError(
        error instanceof Error ? error.message : 'Не удалось переименовать элемент',
      );
    } finally {
      setRenaming(false);
    }
  };

  const openDeleteDialog = (entry: ProjectEntry, isGhost: boolean) => {
    if (entry.path === ROOT_PATH || isGhost) return;
    setContextMenu(null);
    setDeleteDialog({ entry, isGhost });
    setDeleteError(null);
  };

  const closeDeleteDialog = () => {
    if (deleting) return;
    setDeleteDialog(null);
    setDeleteError(null);
    window.requestAnimationFrame(() => treeRef.current?.focus({ preventScroll: true }));
  };

  const submitDelete = async () => {
    if (!deleteDialog || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await useFileTreeStore.getState().deleteEntry(deleteDialog.entry.path, {
        onDeleted: async (deletedPath) => {
          await documentService.deletePath(deletedPath);
        },
      });
      setDeleteDialog(null);
      setDeleteError(null);
      window.requestAnimationFrame(() => treeRef.current?.focus({ preventScroll: true }));
    } catch (error) {
      setDeleteError(
        error instanceof Error ? error.message : 'Не удалось удалить элемент',
      );
    } finally {
      setDeleting(false);
    }
  };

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

  const showStageNotice = useCallback((type: StageNotice['type'], text: string) => {
    setStageNotice({ type, text });
    if (stageNoticeTimerRef.current !== null) {
      window.clearTimeout(stageNoticeTimerRef.current);
    }
    stageNoticeTimerRef.current = window.setTimeout(() => {
      stageNoticeTimerRef.current = null;
      setStageNotice(null);
    }, 4000);
  }, []);

  const collectStagePaths = useCallback(
    (entry: ProjectEntry): string[] => {
      if (!entry.path) {
        return gitEntries
          .filter((item) => item.status !== 'ignored')
          .map((item) => item.path);
      }
      const prefix = `${entry.path}/`;
      return gitEntries
        .filter(
          (item) =>
            item.status !== 'ignored' &&
            (item.path === entry.path || item.path.startsWith(prefix)),
        )
        .map((item) => item.path);
    },
    [gitEntries],
  );

  const stageSelectedTreeEntry = useCallback(() => {
    if (!activeProject || staging) return;
    const current = selectedIndex >= 0 ? navigableRows[selectedIndex] : null;
    const targetEntry: ProjectEntry | null =
      current?.entry ??
      (selectedPath !== null
        ? {
            name: selectedPath.slice(selectedPath.lastIndexOf('/') + 1) || activeProject.name,
            path: selectedPath,
            type: selectedType ?? (selectedPath === ROOT_PATH ? 'directory' : 'file'),
          }
        : null);
    if (!targetEntry) return;
    const paths = collectStagePaths(targetEntry);
    if (paths.length === 0) {
      showStageNotice('warning', 'Нет изменений для добавления в индекс');
      return;
    }
    setStaging(true);
    void useGitCommitStore
      .getState()
      .stageForProject(activeProject.id, paths)
      .then((outcome) => {
        setStaging(false);
        if (outcome.ok) {
          showStageNotice(
            'success',
            `Добавлено в индекс: ${outcome.staged.length} файл(ов)`,
          );
        } else if (outcome.warning) {
          showStageNotice('warning', outcome.warning);
        } else if (outcome.error) {
          showStageNotice('error', outcome.error);
        }
      });
  }, [
    activeProject,
    staging,
    selectedIndex,
    navigableRows,
    selectedPath,
    selectedType,
    collectStagePaths,
    showStageNotice,
  ]);

  // Ctrl+Alt+A (как в WebStorm) — добавить изменения выбранного файла/папки в индекс.
  // Слушаем на уровне окна, чтобы сочетание работало и когда фокус ушёл в редактор.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isStageToIndexShortcut(event)) return;
      if (document.querySelector('[aria-modal="true"], [role="dialog"]')) return;
      if (
        createDialog ||
        renameDialog ||
        deleteDialog ||
        createMenu ||
        contextMenu ||
        folderPickerOpen
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      stageSelectedTreeEntry();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [
    stageSelectedTreeEntry,
    createDialog,
    renameDialog,
    deleteDialog,
    createMenu,
    contextMenu,
    folderPickerOpen,
  ]);

  const handleTreeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!activeProject) return;

    const current = selectedIndex >= 0 ? navigableRows[selectedIndex] : null;
    const key = event.key;

    if (
      key === 'ArrowDown' ||
      key === 'ArrowUp' ||
      key === 'PageDown' ||
      key === 'PageUp' ||
      key === 'Home' ||
      key === 'End'
    ) {
      event.preventDefault();
      if (navigableRows.length === 0) return;
      let nextIndex = 0;
      if (key === 'Home') {
        nextIndex = 0;
      } else if (key === 'End') {
        nextIndex = navigableRows.length - 1;
      } else if (key === 'PageDown' || key === 'PageUp') {
        const referenceRow = current
          ? rowRefs.current.get(current.entry.path)
          : navigableRows[0]
            ? rowRefs.current.get(navigableRows[0].entry.path)
            : null;
        const pageStep = getListPageStep(treeRef.current, referenceRow);
        nextIndex = getPageTargetIndex(
          key === 'PageDown' ? 'down' : 'up',
          selectedIndex,
          navigableRows.length,
          pageStep,
        );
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
      if (target) selectTreeEntry(target.entry, target.isGhost, { openFile: false });
      return;
    }

    if (key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      useEditorStore.getState().requestFocus();
      return;
    }

    if (
      key === 'ContextMenu' ||
      key === 'Apps' ||
      event.code === 'ContextMenu' ||
      (key === 'F10' && event.shiftKey)
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      const target = current ?? navigableRows[0] ?? null;
      if (!target) return;
      if (!current) selectTreeEntry(target.entry, target.isGhost, { openFile: false });
      openContextMenuForEntry(target.entry, target.isGhost);
      return;
    }

    if (key === 'F2' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      if (current) openRenameDialog(current.entry, current.isGhost);
      return;
    }

    if (
      key === 'Delete' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      if (event.repeat || !current) return;
      openDeleteDialog(current.entry, current.isGhost);
      return;
    }

    if (key === 'F5') {
      event.preventDefault();
      void refresh();
      return;
    }

    if (key === 'Insert' && event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      openCreateMenu(baseDirForEntry(current?.entry ?? null));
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
      startSpeedSearch(key);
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
        selectTreeEntry(nextRow.entry, nextRow.isGhost, { openFile: false });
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
      if (parentRow) {
        selectTreeEntry(parentRow.entry, parentRow.isGhost, { openFile: false });
      }
      return;
    }

    if (key === 'Enter') {
      event.preventDefault();
      if (entry.type === 'directory') {
        toggleTreeDirectory(entry, current.isGhost);
      } else if (!current.isGhost) {
        openFile(entry.path);
        useEditorStore.getState().requestFocus(entry.path);
      }
      return;
    }

    if (key === ' ' && entry.type === 'directory') {
      event.preventDefault();
      toggleTreeDirectory(entry, current.isGhost);
      return;
    }
  };

  const openContextMenuAt = (
    entry: ProjectEntry,
    isGhost: boolean,
    clientX: number,
    clientY: number,
    viaKeyboard = false,
  ) => {
    const menuWidth = 240;
    const menuHeight = 420;
    const x = Math.max(8, Math.min(clientX, window.innerWidth - menuWidth - 8));
    const y = Math.max(8, Math.min(clientY, window.innerHeight - menuHeight - 8));
    setContextMenu({ x, y, entry, isGhost, viaKeyboard });
  };

  const openContextMenuForEntry = (entry: ProjectEntry, isGhost: boolean) => {
    treeRef.current?.focus({ preventScroll: true });
    selectTreeEntry(entry, isGhost, { openFile: false });

    const rowElement = rowRefs.current.get(entry.path);
    if (rowElement) {
      const rect = rowElement.getBoundingClientRect();
      openContextMenuAt(entry, isGhost, rect.left + 24, rect.bottom + 2, true);
      return;
    }
    const treeRect = treeRef.current?.getBoundingClientRect();
    openContextMenuAt(
      entry,
      isGhost,
      (treeRect?.left ?? 8) + 16,
      (treeRect?.top ?? 8) + 32,
      true,
    );
  };

  const openContextMenu = (
    event: ReactMouseEvent,
    entry: ProjectEntry,
    isGhost: boolean,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    treeRef.current?.focus({ preventScroll: true });
    selectTreeEntry(entry, isGhost, { openFile: false });
    openContextMenuAt(entry, isGhost, event.clientX, event.clientY);
  };

  const handleTreeContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const current = selectedIndex >= 0 ? navigableRows[selectedIndex] : null;
    const target = current ?? navigableRows[0] ?? null;
    if (!target) return;
    openContextMenuForEntry(target.entry, target.isGhost);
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
      const matches = findSpeedSearchMatches(speedSearch?.query ?? '');
      const index = activeSpeedSearchIndex >= 0 ? activeSpeedSearchIndex : 0;
      const match = matches[index];
      if (match) {
        if (match.entry.type === 'directory') {
          toggleTreeDirectory(match.entry, match.isGhost);
          closeSpeedSearch();
        } else {
          openFile(match.entry.path);
          closeSpeedSearch(false);
          useEditorStore.getState().requestFocus(match.entry.path);
        }
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSpeedSearch();
    }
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
            data-project-menu-button="true"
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
                    setFolderPickerOpen(true);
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
            onClick={() => setFolderPickerOpen(true)}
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
          onContextMenu={handleTreeContextMenu}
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
                  if (speedSearch) setSpeedSearch(null);
                  if (isDirectory || isGhost) {
                    treeRef.current?.focus({ preventScroll: true });
                    selectTreeEntry(entry, isGhost);
                  } else {
                    selectTreeEntry(entry, isGhost);
                    useEditorStore.getState().requestFocus(entry.path);
                  }
                }}
                onDoubleClick={() => {
                  if (isDirectory) toggleTreeDirectory(entry, isGhost);
                  else if (!isGhost) openFile(entry.path);
                }}
                onContextMenu={(event) => openContextMenu(event, entry, isGhost)}
                className={`group flex h-[24px] cursor-pointer select-none items-center gap-0.5 whitespace-nowrap pr-2 text-[13px] leading-none ${
                  isSelected
                    ? treeFocused || speedSearch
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
                  {renderEntryName(entry.name, !isRoot && !isGhost)}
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

      {activeProject && speedSearch && (
        <div
          data-speed-search="true"
          className="flex shrink-0 items-center gap-1.5 border-t border-blue-500/60 bg-[#2b2d30] px-2 py-1.5"
        >
          <Search size={13} className="shrink-0 text-blue-400" />
          <input
            ref={speedSearchInputRef}
            value={speedSearch.query}
            onChange={(event) => updateSpeedSearchQuery(event.target.value)}
            onKeyDown={handleSpeedSearchKeyDown}
            onBlur={(event) => {
              const next = event.relatedTarget as HTMLElement | null;
              if (!next || !next.closest('[data-speed-search="true"]')) {
                setSpeedSearch(null);
              }
            }}
            placeholder="Поиск по имени файла или папки…"
            className="min-w-0 flex-1 bg-transparent text-xs text-slate-100 outline-none placeholder:text-slate-500"
          />
          <span className="shrink-0 text-[10px] tabular-nums text-slate-500">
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
            <X size={12} />
          </button>
        </div>
      )}

      {createMenu && activeProject && (
        <div
          ref={createMenuRef}
          className="fixed z-50 w-56 rounded-lg border border-slate-700 bg-[#2b2d30] p-1.5 shadow-2xl"
          style={{ left: createMenu.x, top: createMenu.y }}
          onMouseDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              const next =
                document.activeElement === createMenuFirstRef.current
                  ? createMenuSecondRef.current
                  : createMenuFirstRef.current;
              next?.focus();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setCreateMenu(null);
              treeRef.current?.focus({ preventScroll: true });
            }
          }}
        >
          <div className="px-2 pb-1 pt-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
            Новый
          </div>
          <button
            ref={createMenuFirstRef}
            type="button"
            className={menuItemClass}
            onClick={() => startCreate('file', createMenu.baseDir)}
          >
            <FilePlus size={13} />
            Файл…
          </button>
          <button
            ref={createMenuSecondRef}
            type="button"
            className={menuItemClass}
            onClick={() => startCreate('directory', createMenu.baseDir)}
          >
            <FolderPlus size={13} />
            Папка…
          </button>
        </div>
      )}

      {createDialog && activeProject && (
        <div
          className="fixed inset-0 z-[100] flex items-start justify-center bg-black/35 pt-28"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeCreateDialog();
          }}
        >
          <div
            className="w-[min(460px,92vw)] rounded-xl border border-slate-700 bg-[#2b2d30] p-4 shadow-2xl"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closeCreateDialog();
              }
            }}
          >
            <div className="mb-1 flex items-center gap-2 text-sm font-medium text-slate-100">
              {createDialog.kind === 'file' ? (
                <FilePlus size={15} className="text-blue-400" />
              ) : (
                <FolderPlus size={15} className="text-blue-400" />
              )}
              {createDialog.kind === 'file' ? 'Новый файл' : 'Новая папка'}
            </div>
            <div className="mb-3 text-[11px] leading-relaxed text-slate-500">
              Папка:{' '}
              <span className="font-mono text-slate-400">
                {createDialog.baseDir || 'корень проекта'}
              </span>
              <br />
              Можно указать путь через <span className="font-mono text-slate-400">/</span> —
              вложенные папки создадутся автоматически; путь, начинающийся с{' '}
              <span className="font-mono text-slate-400">/</span>, отсчитывается от корня проекта.
            </div>
            <input
              ref={createInputRef}
              value={createName}
              disabled={creating}
              onChange={(event) => {
                setCreateName(event.target.value);
                if (createError) setCreateError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void submitCreate();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  closeCreateDialog();
                }
              }}
              placeholder={
                createDialog.kind === 'file'
                  ? 'например: components/Button.tsx'
                  : 'например: components/ui'
              }
              className="w-full rounded-md border border-slate-600 bg-[#1e1f22] px-2.5 py-2 font-mono text-xs text-slate-100 outline-none placeholder:text-slate-600 focus:border-blue-500"
            />
            {createError && (
              <div className="mt-2 rounded border border-red-500/30 bg-red-950/30 px-2 py-1.5 text-[11px] text-red-300">
                {createError}
              </div>
            )}
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={creating}
                onClick={closeCreateDialog}
                className="rounded-md px-3 py-1.5 text-xs text-slate-400 transition hover:bg-white/5 hover:text-slate-200 disabled:opacity-50"
              >
                Отмена
              </button>
              <button
                type="button"
                disabled={creating}
                onClick={() => void submitCreate()}
                className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500 disabled:cursor-default disabled:opacity-50"
              >
                {creating ? 'Создание…' : 'Создать'}
              </button>
            </div>
          </div>
        </div>
      )}

      {renameDialog && activeProject && (
        <div
          className="fixed inset-0 z-[100] flex items-start justify-center bg-black/35 pt-28"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeRenameDialog();
          }}
        >
          <div
            className="w-[min(460px,92vw)] rounded-xl border border-slate-700 bg-[#2b2d30] p-4 shadow-2xl"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closeRenameDialog();
              }
            }}
          >
            <div className="mb-1 flex items-center gap-2 text-sm font-medium text-slate-100">
              <Pencil size={15} className="text-blue-400" />
              {renameDialog.entry.type === 'file'
                ? 'Переименовать файл'
                : 'Переименовать папку'}
            </div>
            <div className="mb-3 text-[11px] leading-relaxed text-slate-500">
              Папка:{' '}
              <span className="font-mono text-slate-400">
                {parentDirOf(renameDialog.entry.path) || 'корень проекта'}
              </span>
            </div>
            <input
              ref={renameInputRef}
              value={renameName}
              disabled={renaming}
              onChange={(event) => {
                setRenameName(event.target.value);
                if (renameError) setRenameError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void submitRename();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  closeRenameDialog();
                }
              }}
              placeholder="Новое имя"
              className="w-full rounded-md border border-slate-600 bg-[#1e1f22] px-2.5 py-2 font-mono text-xs text-slate-100 outline-none placeholder:text-slate-600 focus:border-blue-500"
            />
            <label
              title="Рефакторинг с поиском использований пока недоступен"
              className="mt-3 flex cursor-not-allowed items-start gap-2 text-[11px] leading-relaxed text-slate-500"
            >
              <input
                type="checkbox"
                disabled
                className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-blue-600 opacity-50"
              />
              <span>
                Искать использования при переименовании
                <span className="block text-[10px] text-slate-600">
                  Рефакторинг с поиском использований — отдельная функция, пока недоступна
                </span>
              </span>
            </label>
            {renameError && (
              <div className="mt-2 rounded border border-red-500/30 bg-red-950/30 px-2 py-1.5 text-[11px] text-red-300">
                {renameError}
              </div>
            )}
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={renaming}
                onClick={closeRenameDialog}
                className="rounded-md px-3 py-1.5 text-xs text-slate-400 transition hover:bg-white/5 hover:text-slate-200 disabled:opacity-50"
              >
                Отмена
              </button>
              <button
                type="button"
                disabled={renaming}
                onClick={() => void submitRename()}
                className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500 disabled:cursor-default disabled:opacity-50"
              >
                {renaming ? 'Переименование…' : 'Переименовать'}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteDialog && activeProject && (
        <div
          className="fixed inset-0 z-[100] flex items-start justify-center bg-black/35 pt-28"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeDeleteDialog();
          }}
        >
          <div
            className="w-[min(460px,92vw)] rounded-xl border border-slate-700 bg-[#2b2d30] p-4 shadow-2xl"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closeDeleteDialog();
              }
            }}
          >
            <div className="mb-1 flex items-center gap-2 text-sm font-medium text-slate-100">
              <Trash2 size={15} className="text-red-400" />
              {deleteDialog.entry.type === 'file' ? 'Удалить файл' : 'Удалить папку'}
            </div>
            <div className="mb-3 text-[11px] leading-relaxed text-slate-400">
              Элемент:{' '}
              <span className="break-all font-mono text-slate-300">
                {deleteDialog.entry.path}
              </span>
              <br />
              {deleteDialog.entry.type === 'file'
                ? 'Файл будет удалён с диска без возможности восстановления.'
                : 'Папка и всё её содержимое будут удалены с диска без возможности восстановления.'}
            </div>
            {deleteError && (
              <div className="mt-2 rounded border border-red-500/30 bg-red-950/30 px-2 py-1.5 text-[11px] text-red-300">
                {deleteError}
              </div>
            )}
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                autoFocus
                disabled={deleting}
                onClick={closeDeleteDialog}
                className="rounded-md px-3 py-1.5 text-xs text-slate-400 transition hover:bg-white/5 hover:text-slate-200 disabled:opacity-50"
              >
                Отмена
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void submitDelete()}
                className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-red-500 disabled:cursor-default disabled:opacity-50"
              >
                {deleting ? 'Удаление…' : 'Удалить'}
              </button>
            </div>
          </div>
        </div>
      )}

      {stageNotice && (
        <div
          className={`fixed bottom-6 left-1/2 z-[130] -translate-x-1/2 rounded-md border px-3 py-1.5 text-xs shadow-2xl ${
            stageNotice.type === 'error'
              ? 'border-red-500/50 bg-red-950/90 text-red-200'
              : stageNotice.type === 'warning'
                ? 'border-amber-500/50 bg-amber-950/90 text-amber-200'
                : 'border-emerald-500/50 bg-[#2b2d30] text-slate-200'
          }`}
        >
          {stageNotice.text}
        </div>
      )}

      {folderPickerOpen && (
        <FolderPickerDialog
          initialPath={activeProject?.path ?? null}
          onClose={() => setFolderPickerOpen(false)}
          onSelect={(selectedPath) => {
            setFolderPickerOpen(false);
            void openProject(selectedPath);
          }}
        />
      )}

      {contextMenu && activeProject && (
        <div
          ref={contextMenuRef}
          role="menu"
          className="fixed z-50 w-60 rounded-lg border border-slate-700 bg-[#2b2d30] p-1.5 shadow-2xl"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onMouseDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setContextMenu(null);
              treeRef.current?.focus({ preventScroll: true });
              return;
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              event.stopPropagation();
              const items = Array.from(
                event.currentTarget.querySelectorAll<HTMLButtonElement>(
                  'button:not(:disabled)',
                ),
              );
              if (items.length === 0) return;
              const activeIndex = items.indexOf(
                document.activeElement as HTMLButtonElement,
              );
              const delta = event.key === 'ArrowDown' ? 1 : -1;
              const nextIndex =
                activeIndex === -1
                  ? delta > 0
                    ? 0
                    : items.length - 1
                  : (activeIndex + delta + items.length) % items.length;
              items[nextIndex]?.focus({ preventScroll: true });
            }
          }}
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

          <div className="my-1 h-px bg-slate-700/70" />

          <button
            type="button"
            role="menuitem"
            disabled={contextMenuRollbackPaths.length === 0}
            title={
              contextMenuRollbackPaths.length === 0
                ? 'Нет локальных изменений для отката'
                : `Откатить локальные изменения выбранного файла/папки (${GIT_ROLLBACK_SHORTCUT})`
            }
            className={`${menuItemClass} disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-slate-300`}
            onClick={() => {
              if (!activeProject || contextMenuRollbackPaths.length === 0) return;
              setContextMenu(null);
              useGitRollbackStore.getState().requestRollback({
                projectId: activeProject.id,
                paths: contextMenuRollbackPaths,
                source: 'explorer-tree',
              });
            }}
          >
            <Undo2 size={13} />
            Откатить изменения… ({GIT_ROLLBACK_SHORTCUT})
          </button>

          <div className="my-1 h-px bg-slate-700/70" />

          <button
            type="button"
            className={menuItemClass}
            onClick={() => startCreate('file', baseDirForEntry(contextMenu.entry))}
          >
            <FilePlus size={13} />
            Новый файл…
          </button>
          <button
            type="button"
            className={menuItemClass}
            onClick={() => startCreate('directory', baseDirForEntry(contextMenu.entry))}
          >
            <FolderPlus size={13} />
            Новая папка…
          </button>
          {contextMenu.entry.path !== ROOT_PATH && !contextMenu.isGhost && (
            <>
              <button
                type="button"
                role="menuitem"
                className={menuItemClass}
                onClick={() => {
                  openRenameDialog(contextMenu.entry, contextMenu.isGhost);
                }}
              >
                <Pencil size={13} />
                Переименовать… (F2)
              </button>
              <button
                type="button"
                role="menuitem"
                className={`${menuItemClass} text-red-300 hover:bg-red-500/20 hover:text-red-200`}
                onClick={() => {
                  openDeleteDialog(contextMenu.entry, contextMenu.isGhost);
                }}
              >
                <Trash2 size={13} />
                Удалить (Delete)
              </button>
            </>
          )}

          <div className="my-1 h-px bg-slate-700/70" />

          <button
            type="button"
            className={menuItemClass}
            onClick={() => {
              copyText(contextMenu.entry.path);
              setContextMenu(null);
            }}
          >
            <Copy size={13} />
            Копировать относительный путь (Ctrl+Shift+C)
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
