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
  ChevronRight,
  Eye,
  FolderTree,
  GitBranch,
  GitCommitHorizontal,
  List,
  Loader2,
  MinusSquare,
  RefreshCw,
  Search,
  Square,
  SquareCheck,
  X,
} from 'lucide-react';
import type { ProjectGitChangeEntry } from '@/shared/types';
import {
  getListPageStep,
  getPageTargetIndex,
} from '@/shared/ui/listKeyboard';
import { isStageToIndexShortcut } from '@/shared/ui/shortcuts';
import { FileTypeIcon } from '@/modules/projects/components/FileTypeIcon';
import { useFileTreeStore } from '@/modules/projects/fileTreeStore';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { useGitCommitStore } from '@/modules/git/store';
import {
  describeGitEntry,
  formatGitBranchLabel,
  GIT_STATUS_LETTERS,
  GIT_STATUS_TEXT_CLASS,
} from '@/modules/git/status';

const EMPTY_ENTRIES: ProjectGitChangeEntry[] = [];

type ChangeGroupId = 'changes' | 'unversioned';
type CheckState = 'all' | 'none' | 'some';

interface ChangeGroupMeta {
  id: ChangeGroupId;
  label: string;
}

const CHANGE_GROUPS: ChangeGroupMeta[] = [
  { id: 'changes', label: 'Изменения' },
  { id: 'unversioned', label: 'Неотслеживаемые файлы' },
];

interface ChangeTreeFolderNode {
  kind: 'folder';
  path: string;
  name: string;
  children: ChangeTreeNode[];
  filePaths: string[];
}

interface ChangeTreeFileNode {
  kind: 'file';
  path: string;
  name: string;
  entry: ProjectGitChangeEntry;
}

type ChangeTreeNode = ChangeTreeFolderNode | ChangeTreeFileNode;

interface FilePanelRow {
  kind: 'file';
  groupId: ChangeGroupId;
  path: string;
  name: string;
  entry: ProjectGitChangeEntry;
  depth: number;
}

interface FolderPanelRow {
  kind: 'folder';
  groupId: ChangeGroupId;
  key: string;
  folder: ChangeTreeFolderNode;
  depth: number;
  expanded: boolean;
}

type ChangePanelRow = FilePanelRow | FolderPanelRow;

interface ChangeGroupSection extends ChangeGroupMeta {
  entries: ProjectGitChangeEntry[];
  rows: ChangePanelRow[];
}

type TreeNavRow =
  | {
      kind: 'group';
      key: string;
      groupId: ChangeGroupId;
      group: ChangeGroupSection;
    }
  | {
      kind: 'folder';
      key: string;
      groupId: ChangeGroupId;
      row: FolderPanelRow;
    }
  | {
      kind: 'file';
      key: string;
      groupId: ChangeGroupId;
      path: string;
      entry: ProjectGitChangeEntry;
      row: FilePanelRow;
    };

type FileNavRow = Extract<TreeNavRow, { kind: 'file' }>;

interface SpeedSearchState {
  query: string;
  matchIndex: number;
}

function fileNameOf(relativePath: string): string {
  const index = relativePath.lastIndexOf('/');
  return index === -1 ? relativePath : relativePath.slice(index + 1);
}

function dirNameOf(relativePath: string): string {
  const index = relativePath.lastIndexOf('/');
  return index === -1 ? '' : relativePath.slice(0, index);
}

function compareNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

function buildChangeTree(entries: ProjectGitChangeEntry[]): ChangeTreeNode[] {
  const root: ChangeTreeFolderNode = {
    kind: 'folder',
    path: '',
    name: '',
    children: [],
    filePaths: [],
  };
  const folders = new Map<string, ChangeTreeFolderNode>([['', root]]);

  for (const entry of entries) {
    const segments = entry.path.split('/').filter(Boolean);
    if (segments.length === 0) continue;

    let parent = root;
    for (let index = 0; index < segments.length - 1; index += 1) {
      const folderPath = segments.slice(0, index + 1).join('/');
      let folder = folders.get(folderPath);
      if (!folder) {
        folder = {
          kind: 'folder',
          path: folderPath,
          name: segments[index],
          children: [],
          filePaths: [],
        };
        folders.set(folderPath, folder);
        parent.children.push(folder);
      }
      parent = folder;
    }

    parent.children.push({
      kind: 'file',
      path: entry.path,
      name: segments[segments.length - 1],
      entry,
    });
  }

  const finalize = (folder: ChangeTreeFolderNode) => {
    folder.children.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
      return compareNames(a.name, b.name);
    });
    folder.filePaths = [];
    for (const child of folder.children) {
      if (child.kind === 'folder') {
        finalize(child);
        folder.filePaths.push(...child.filePaths);
      } else {
        folder.filePaths.push(child.path);
      }
    }
  };
  finalize(root);

  return root.children;
}

function flattenTreeRows(
  nodes: ChangeTreeNode[],
  groupId: ChangeGroupId,
  depth: number,
  isCollapsed: (key: string) => boolean,
  rows: ChangePanelRow[],
) {
  for (const node of nodes) {
    if (node.kind === 'folder') {
      const key = `${groupId}:${node.path}`;
      const expanded = !isCollapsed(key);
      rows.push({
        kind: 'folder',
        groupId,
        key,
        folder: node,
        depth,
        expanded,
      });
      if (expanded) {
        flattenTreeRows(node.children, groupId, depth + 1, isCollapsed, rows);
      }
    } else {
      rows.push({
        kind: 'file',
        groupId,
        path: node.path,
        name: node.name,
        entry: node.entry,
        depth,
      });
    }
  }
}

function getCheckState(paths: string[], checked: Record<string, boolean>): CheckState {
  if (paths.length === 0) return 'none';
  let count = 0;
  for (const path of paths) {
    if (checked[path]) count += 1;
  }
  if (count === 0) return 'none';
  if (count === paths.length) return 'all';
  return 'some';
}

function SelectionCheckbox({
  state,
  size = 14,
  disabled = false,
  title,
  label,
  onToggle,
}: {
  state: CheckState;
  size?: number;
  disabled?: boolean;
  title: string;
  label: string;
  onToggle: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={state === 'all' ? true : state === 'some' ? 'mixed' : false}
      aria-label={label}
      title={title}
      disabled={disabled}
      onClick={onToggle}
      onDoubleClick={(event) => event.stopPropagation()}
      className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-slate-400 transition hover:bg-white/10 disabled:cursor-default disabled:opacity-50"
    >
      {state === 'all' ? (
        <SquareCheck size={size} className="text-blue-400" />
      ) : state === 'some' ? (
        <MinusSquare size={size} className="text-blue-400" />
      ) : (
        <Square size={size} className="text-slate-500" />
      )}
    </button>
  );
}

// Список изменённых файлов показывается в боковой панели вместо дерева проекта.
export function CommitChangesPanel() {
  const {
    projectId,
    status,
    statusLoading,
    statusRefreshing,
    statusError,
    checked,
    activePath,
    committing,
    rollingBack,
    staging,
    viewMode,
    loadStatus,
    selectFile,
    toggleChecked,
    setCheckedPaths,
    setAllChecked,
    setViewMode,
    refresh,
    stageForProject,
    initRepository,
  } = useGitCommitStore();

  const closeCommitPanel = useWorkspaceStore((s) => s.closeCommitPanel);

  const [listFocused, setListFocused] = useState(false);
  const [treeSelectedKey, setTreeSelectedKey] = useState<string | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<ChangeGroupId>>(
    () => new Set(),
  );
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(
    () => new Set(),
  );
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [speedSearch, setSpeedSearch] = useState<SpeedSearchState | null>(null);

  const fileListRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const viewMenuRef = useRef<HTMLDivElement | null>(null);
  const speedSearchInputRef = useRef<HTMLInputElement | null>(null);
  const initialListFocusDoneRef = useRef(false);
  const speedSearchOpen = speedSearch !== null;

  const entries = status?.entries ?? EMPTY_ENTRIES;
  const busy = committing || rollingBack || staging;

  const checkedCount = entries.reduce(
    (count, entry) => count + (checked[entry.path] ? 1 : 0),
    0,
  );
  const allChecked = entries.length > 0 && checkedCount === entries.length;

  const groups = useMemo<ChangeGroupSection[]>(() => {
    const grouped: Record<ChangeGroupId, ProjectGitChangeEntry[]> = {
      changes: [],
      unversioned: [],
    };
    for (const entry of entries) {
      if (entry.untracked) grouped.unversioned.push(entry);
      else grouped.changes.push(entry);
    }

    return CHANGE_GROUPS.map((meta) => {
      const groupEntries = grouped[meta.id];
      const rows: ChangePanelRow[] = [];
      if (groupEntries.length > 0 && !collapsedGroups.has(meta.id)) {
        if (viewMode === 'tree') {
          flattenTreeRows(
            buildChangeTree(groupEntries),
            meta.id,
            0,
            (key) => collapsedFolders.has(key),
            rows,
          );
        } else {
          const sorted = [...groupEntries].sort((a, b) => compareNames(a.path, b.path));
          for (const entry of sorted) {
            rows.push({
              kind: 'file',
              groupId: meta.id,
              path: entry.path,
              name: fileNameOf(entry.path),
              entry,
              depth: 0,
            });
          }
        }
      }
      return { ...meta, entries: groupEntries, rows };
    }).filter((group) => group.entries.length > 0);
  }, [entries, viewMode, collapsedGroups, collapsedFolders]);

  const navRows = useMemo<TreeNavRow[]>(() => {
    const result: TreeNavRow[] = [];
    for (const group of groups) {
      if (viewMode === 'tree') {
        result.push({
          kind: 'group',
          key: `group:${group.id}`,
          groupId: group.id,
          group,
        });
      }
      for (const row of group.rows) {
        if (row.kind === 'folder') {
          result.push({
            kind: 'folder',
            key: `folder:${row.key}`,
            groupId: row.groupId,
            row,
          });
        } else {
          result.push({
            kind: 'file',
            key: `file:${row.path}`,
            groupId: row.groupId,
            path: row.path,
            entry: row.entry,
            row,
          });
        }
      }
    }
    return result;
  }, [groups, viewMode]);

  const activeFileKey = activePath ? `file:${activePath}` : null;
  const selectedNavKey = useMemo(() => {
    if (treeSelectedKey && navRows.some((row) => row.key === treeSelectedKey)) {
      return treeSelectedKey;
    }
    if (activeFileKey && navRows.some((row) => row.key === activeFileKey)) {
      return activeFileKey;
    }
    return null;
  }, [treeSelectedKey, navRows, activeFileKey]);

  /* ------------------------- Speed Search (как в дереве проекта) ------------------------- */

  const speedSearchMatches = useMemo<FileNavRow[]>(() => {
    const query = speedSearch?.query.trim().toLowerCase() ?? '';
    if (!query) return [];
    return navRows.filter(
      (row): row is FileNavRow =>
        row.kind === 'file' && fileNameOf(row.path).toLowerCase().includes(query),
    );
  }, [navRows, speedSearch?.query]);

  const findSpeedSearchMatches = (query: string): FileNavRow[] => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    return navRows.filter(
      (row): row is FileNavRow =>
        row.kind === 'file' && fileNameOf(row.path).toLowerCase().includes(needle),
    );
  };

  const selectSpeedSearchMatch = (row: FileNavRow) => {
    setTreeSelectedKey(row.key);
    selectFile(row.path);
  };

  const startSpeedSearch = (initialKey: string) => {
    const matches = findSpeedSearchMatches(initialKey);
    let matchIndex = 0;
    const selectedIndex = selectedNavKey
      ? navRows.findIndex((row) => row.key === selectedNavKey)
      : -1;
    if (selectedIndex >= 0 && selectedNavKey) {
      const currentMatch = matches.findIndex((row) => row.key === selectedNavKey);
      if (currentMatch >= 0) {
        matchIndex = currentMatch;
      } else {
        const after = matches.findIndex(
          (row) => navRows.findIndex((item) => item.key === row.key) > selectedIndex,
        );
        matchIndex = after >= 0 ? after : 0;
      }
    }
    setSpeedSearch({ query: initialKey, matchIndex });
    if (matches[matchIndex]) selectSpeedSearchMatch(matches[matchIndex]);
  };

  const updateSpeedSearchQuery = (value: string) => {
    const matches = findSpeedSearchMatches(value);
    const currentMatch = selectedNavKey
      ? matches.findIndex((row) => row.key === selectedNavKey)
      : -1;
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

  const closeSpeedSearch = (refocusList = true) => {
    setSpeedSearch(null);
    if (refocusList) {
      window.requestAnimationFrame(() => fileListRef.current?.focus({ preventScroll: true }));
    }
  };

  const activeSpeedSearchIndex =
    speedSearch && speedSearchMatches.length > 0
      ? Math.min(Math.max(0, speedSearch.matchIndex), speedSearchMatches.length - 1)
      : -1;

  const focusCommitMessage = () => {
    document
      .querySelector<HTMLTextAreaElement>('[data-commit-message="true"]')
      ?.focus({ preventScroll: true });
  };

  const renderFileName = (name: string) => {
    if (!speedSearch) return name;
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

  useEffect(() => {
    setCollapsedFolders(new Set());
    setCollapsedGroups(new Set());
    setTreeSelectedKey(null);
    setSpeedSearch(null);
  }, [projectId]);

  // Ctrl+K открывает режим коммита с фокусом в списке файлов.
  useEffect(() => {
    if (initialListFocusDoneRef.current) return;
    if (!status?.isGitRepository) return;
    const frame = window.requestAnimationFrame(() => {
      const list = fileListRef.current;
      if (!list) return;
      initialListFocusDoneRef.current = true;
      list.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [status?.isGitRepository, status]);

  useEffect(() => {
    if (!speedSearchOpen) return;
    const input = speedSearchInputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    const length = input.value.length;
    input.setSelectionRange(length, length);
  }, [speedSearchOpen]);

  useEffect(() => {
    if (!viewMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!viewMenuRef.current?.contains(event.target as Node)) {
        setViewMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setViewMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [viewMenuOpen]);

  const openFileInExplorer = useCallback(
    (path: string) => {
      const entry = entries.find((item) => item.path === path);
      if (!entry || entry.status === 'deleted') return;
      useFileTreeStore.getState().openFile(path);
      useWorkspaceStore.getState().setPanel('explorer');
    },
    [entries],
  );

  useEffect(() => {
    if (!selectedNavKey) return;
    rowRefs.current.get(selectedNavKey)?.scrollIntoView({ block: 'nearest' });
  }, [selectedNavKey, viewMode, entries.length, collapsedGroups, collapsedFolders]);

  const setRowRef = useCallback((key: string, node: HTMLDivElement | null) => {
    if (node) rowRefs.current.set(key, node);
    else rowRefs.current.delete(key);
  }, []);

  const toggleGroupCollapsed = (id: ChangeGroupId) => {
    setCollapsedGroups((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleFolderCollapsed = (key: string) => {
    setCollapsedFolders((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectNavRow = (row: TreeNavRow) => {
    setTreeSelectedKey(row.key);
    if (row.kind === 'file') selectFile(row.path);
  };

  const selectedNavRow = useMemo(
    () =>
      selectedNavKey
        ? navRows.find((row) => row.key === selectedNavKey) ?? null
        : null,
    [selectedNavKey, navRows],
  );

  const stageSelectedChanges = useCallback(() => {
    if (busy || !projectId) return;
    let paths: string[];
    if (!selectedNavRow) {
      if (!activePath) return;
      paths = [activePath];
    } else if (selectedNavRow.kind === 'group') {
      paths = selectedNavRow.group.entries.map((entry) => entry.path);
    } else if (selectedNavRow.kind === 'folder') {
      paths = selectedNavRow.row.folder.filePaths;
    } else {
      paths = [selectedNavRow.path];
    }
    if (paths.length === 0) return;
    void stageForProject(projectId, paths);
  }, [busy, projectId, selectedNavRow, activePath, stageForProject]);

  // Ctrl+Alt+A (как в WebStorm) — добавить выбранные изменения в индекс.
  // Слушаем на уровне окна, чтобы сочетание работало при фокусе не только в списке.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isStageToIndexShortcut(event)) return;
      if (document.querySelector('[aria-modal="true"], [role="dialog"]')) return;
      if (!status?.isGitRepository) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      stageSelectedChanges();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [stageSelectedChanges, status?.isGitRepository]);

  const handleListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const key = event.key;

    if (key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const textarea = document.querySelector<HTMLTextAreaElement>(
        '[data-commit-message="true"]',
      );
      if (textarea) {
        event.preventDefault();
        event.stopPropagation();
        textarea.focus({ preventScroll: true });
      }
      return;
    }

    if (navRows.length === 0) return;
    const currentIndex = selectedNavKey
      ? navRows.findIndex((row) => row.key === selectedNavKey)
      : -1;
    const current = currentIndex >= 0 ? navRows[currentIndex] : null;

    if (
      key === 'ArrowDown' ||
      key === 'ArrowUp' ||
      key === 'PageDown' ||
      key === 'PageUp' ||
      key === 'Home' ||
      key === 'End'
    ) {
      event.preventDefault();
      let nextIndex = 0;
      if (key === 'Home') {
        nextIndex = 0;
      } else if (key === 'End') {
        nextIndex = navRows.length - 1;
      } else if (key === 'PageDown' || key === 'PageUp') {
        const referenceRow = current
          ? rowRefs.current.get(current.key)
          : navRows[0]
            ? rowRefs.current.get(navRows[0].key)
            : null;
        const pageStep = getListPageStep(fileListRef.current, referenceRow);
        nextIndex = getPageTargetIndex(
          key === 'PageDown' ? 'down' : 'up',
          currentIndex,
          navRows.length,
          pageStep,
        );
      } else if (currentIndex < 0) {
        nextIndex = key === 'ArrowDown' ? 0 : navRows.length - 1;
      } else {
        const delta = key === 'ArrowDown' ? 1 : -1;
        nextIndex = Math.min(
          navRows.length - 1,
          Math.max(0, currentIndex + delta),
        );
      }
      const next = navRows[nextIndex];
      if (next) selectNavRow(next);
      return;
    }

    if (key === 'ArrowRight') {
      if (!current || current.kind === 'file') return;
      event.preventDefault();
      if (current.kind === 'group') {
        if (collapsedGroups.has(current.groupId)) {
          toggleGroupCollapsed(current.groupId);
          return;
        }
        const next = navRows[currentIndex + 1];
        if (next && next.kind !== 'group' && next.groupId === current.groupId) {
          selectNavRow(next);
        }
        return;
      }
      if (!current.row.expanded) {
        toggleFolderCollapsed(current.row.key);
        return;
      }
      const next = navRows[currentIndex + 1];
      if (
        next &&
        next.kind !== 'group' &&
        next.groupId === current.groupId &&
        next.row.depth > current.row.depth
      ) {
        selectNavRow(next);
      }
      return;
    }

    if (key === 'ArrowLeft') {
      if (!current) return;
      if (current.kind === 'group') {
        if (!collapsedGroups.has(current.groupId)) {
          event.preventDefault();
          toggleGroupCollapsed(current.groupId);
        }
        return;
      }
      if (current.kind === 'folder') {
        event.preventDefault();
        if (current.row.expanded) {
          toggleFolderCollapsed(current.row.key);
          return;
        }
        const parentPath = dirNameOf(current.row.folder.path);
        const parent = parentPath
          ? navRows.find(
              (row) =>
                row.kind === 'folder' &&
                row.groupId === current.groupId &&
                row.row.folder.path === parentPath,
            )
          : navRows.find(
              (row) => row.kind === 'group' && row.groupId === current.groupId,
            );
        if (parent) selectNavRow(parent);
        return;
      }
      const parentPath = dirNameOf(current.path);
      const parent = parentPath
        ? navRows.find(
            (row) =>
              row.kind === 'folder' &&
              row.groupId === current.groupId &&
              row.row.folder.path === parentPath,
          )
        : navRows.find(
            (row) => row.kind === 'group' && row.groupId === current.groupId,
          );
      if (parent) {
        event.preventDefault();
        selectNavRow(parent);
      }
      return;
    }

    if (
      key === 'Enter' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey
    ) {
      if ((event.target as HTMLElement).closest('button')) return;
      if (!current) return;
      event.preventDefault();
      if (current.kind === 'group') toggleGroupCollapsed(current.groupId);
      else if (current.kind === 'folder') toggleFolderCollapsed(current.row.key);
      else openFileInExplorer(current.path);
      return;
    }

    if (key === ' ') {
      if ((event.target as HTMLElement).closest('button')) return;
      if (!current || busy) return;
      event.preventDefault();
      if (current.kind === 'group') {
        const group = groups.find((item) => item.id === current.groupId);
        if (!group) return;
        const paths = group.entries.map((entry) => entry.path);
        setCheckedPaths(paths, getCheckState(paths, checked) !== 'all');
      } else if (current.kind === 'folder') {
        const paths = current.row.folder.filePaths;
        setCheckedPaths(paths, getCheckState(paths, checked) !== 'all');
      } else {
        toggleChecked(current.path);
      }
      return;
    }

    if (
      key.length === 1 &&
      key !== ' ' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !(event.target as HTMLElement).closest('input,textarea')
    ) {
      event.preventDefault();
      startSpeedSearch(key);
      return;
    }

    if (
      (event.code === 'KeyA' || key.toLowerCase() === 'a') &&
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      !busy
    ) {
      event.preventDefault();
      setAllChecked(!allChecked);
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
    if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      closeSpeedSearch(false);
      focusCommitMessage();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const index = activeSpeedSearchIndex >= 0 ? activeSpeedSearchIndex : 0;
      const match = speedSearchMatches[index];
      if (match) {
        closeSpeedSearch(false);
        setTreeSelectedKey(match.key);
        selectFile(match.path);
        openFileInExplorer(match.path);
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSpeedSearch();
    }
  };

  const branchLabel = status ? formatGitBranchLabel(status) : 'HEAD';
  const viewModeLabel =
    viewMode === 'tree' ? 'Группировка по папкам' : 'Список файлов';

  const renderFileRow = (row: FilePanelRow) => {
    const entry = row.entry;
    const isSelected = selectedNavKey === `file:${entry.path}`;
    const isChecked = Boolean(checked[entry.path]);
    const isUntracked = entry.untracked || entry.status === 'untracked';
    const name = row.name;
    const dir = viewMode === 'flat' ? dirNameOf(entry.path) : '';
    return (
      <div
        key={`file:${row.groupId}:${entry.path}`}
        ref={(node) => setRowRef(`file:${entry.path}`, node)}
        role="option"
        aria-selected={isSelected}
        title={`${entry.path}${entry.oldPath ? ` ← ${entry.oldPath}` : ''}\n${describeGitEntry(entry)}`}
        style={
          viewMode === 'tree'
            ? { paddingLeft: row.depth * 14 + 6 }
            : { paddingLeft: 8 }
        }
        onClick={() => {
          fileListRef.current?.focus({ preventScroll: true });
          setTreeSelectedKey(`file:${entry.path}`);
          selectFile(entry.path);
        }}
        onDoubleClick={(event) => {
          event.preventDefault();
          openFileInExplorer(entry.path);
        }}
        className={`flex h-[24px] cursor-default select-none items-center gap-1.5 pr-2 text-xs transition ${
          isSelected ? 'bg-blue-600/25 text-white' : 'text-slate-300 hover:bg-white/5'
        }`}
      >
        {viewMode === 'tree' && <span className="h-4 w-4 shrink-0" />}

        <SelectionCheckbox
          state={isChecked ? 'all' : 'none'}
          disabled={busy}
          title={isChecked ? 'Не включать в коммит' : 'Включить в коммит'}
          label={`${isChecked ? 'Не включать' : 'Включить'} ${entry.path} в коммит`}
          onToggle={(event) => {
            event.stopPropagation();
            toggleChecked(entry.path);
          }}
        />

        <FileTypeIcon
          name={name}
          type="file"
          size={14}
          className="shrink-0"
        />

        <span className="min-w-0 flex-1 truncate">
          <span
            className={
              entry.status === 'deleted'
                ? 'text-slate-400 line-through decoration-slate-500/70'
                : isUntracked
                  ? isSelected
                    ? 'text-[#f08a92]'
                    : 'text-[#e06c75]'
                  : isSelected
                    ? 'text-white'
                    : 'text-slate-100'
            }
          >
            {renderFileName(name)}
          </span>
          {dir && (
            <span className="ml-1.5 text-[11px] text-slate-500">{dir}</span>
          )}
        </span>

        <span
          className={`w-3 shrink-0 text-center font-mono text-[11px] font-bold ${
            GIT_STATUS_TEXT_CLASS[entry.status]
          }`}
        >
          {GIT_STATUS_LETTERS[entry.status]}
        </span>
      </div>
    );
  };

  const renderFolderRow = (row: FolderPanelRow) => {
    const { folder, expanded, depth } = row;
    const folderState = getCheckState(folder.filePaths, checked);
    const isSelected = selectedNavKey === `folder:${row.key}`;
    const isUntrackedGroup = row.groupId === 'unversioned';
    return (
      <div
        key={`folder:${row.key}`}
        ref={(node) => setRowRef(`folder:${row.key}`, node)}
        role="option"
        aria-expanded={expanded}
        aria-selected={isSelected}
        title={folder.path}
        onClick={() => {
          fileListRef.current?.focus({ preventScroll: true });
          setTreeSelectedKey(`folder:${row.key}`);
        }}
        onDoubleClick={(event) => {
          event.preventDefault();
          toggleFolderCollapsed(row.key);
        }}
        style={{ paddingLeft: depth * 14 + 6 }}
        className={`flex h-[24px] cursor-default select-none items-center gap-1.5 pr-2 text-xs transition ${
          isSelected ? 'bg-blue-600/25 text-white' : 'text-slate-300 hover:bg-white/5'
        }`}
      >
        <button
          type="button"
          tabIndex={-1}
          aria-label={expanded ? 'Свернуть папку' : 'Развернуть папку'}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            toggleFolderCollapsed(row.key);
          }}
          onDoubleClick={(event) => event.stopPropagation()}
          className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-slate-400 transition hover:bg-white/10 hover:text-slate-100"
        >
          <ChevronRight
            size={13}
            className={`transition-transform duration-100 ${
              expanded ? 'rotate-90' : ''
            }`}
          />
        </button>

        <SelectionCheckbox
          state={folderState}
          size={14}
          disabled={busy}
          title={
            folderState === 'all'
              ? 'Снять выбор со всех файлов папки'
              : 'Выбрать все файлы папки'
          }
          label={`${
            folderState === 'all' ? 'Снять выбор' : 'Выбрать'
          } все файлы папки ${folder.path}`}
          onToggle={(event) => {
            event.stopPropagation();
            setCheckedPaths(folder.filePaths, folderState !== 'all');
          }}
        />

        <FileTypeIcon
          name={folder.name}
          type="directory"
          expanded={expanded}
          size={14}
          className="shrink-0"
        />

        <span
          className={`min-w-0 flex-1 truncate text-[12px] font-medium ${
            isUntrackedGroup
              ? isSelected
                ? 'text-[#f08a92]'
                : 'text-[#e06c75]'
              : isSelected
                ? 'text-white'
                : 'text-slate-200'
          }`}
        >
          {folder.name}
        </span>
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative flex h-9 shrink-0 items-center gap-1.5 border-b border-black/30 px-2.5">
        <GitCommitHorizontal size={15} className="shrink-0 text-blue-400" />
        <span className="shrink-0 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Коммит
        </span>

        {status?.isGitRepository && (
          <span
            title={
              status.upstream
                ? `Ветка: ${branchLabel}\nUpstream: ${status.upstream}`
                : `Ветка: ${branchLabel}\nUpstream не настроен`
            }
            className="ml-0.5 inline-flex min-w-0 items-center gap-1 rounded border border-slate-700/80 bg-[#1e1f22] px-1.5 py-0.5 text-[10px] text-slate-300"
          >
            <GitBranch size={10} className="shrink-0 text-slate-500" />
            <span className="max-w-[84px] truncate">{branchLabel}</span>
            {status.ahead > 0 && (
              <span className="text-emerald-400" title="Коммитов впереди upstream">
                ↑{status.ahead}
              </span>
            )}
            {status.behind > 0 && (
              <span className="text-amber-400" title="Коммитов позади upstream">
                ↓{status.behind}
              </span>
            )}
          </span>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {status?.isGitRepository && (
            <div ref={viewMenuRef} className="relative">
              <button
                type="button"
                title={`Отображение: ${viewModeLabel} (Ctrl+Alt+P)`}
                aria-label="Настройки отображения изменений"
                aria-expanded={viewMenuOpen}
                onClick={() => setViewMenuOpen((open) => !open)}
                className={`rounded p-1 transition ${
                  viewMenuOpen
                    ? 'bg-blue-600/20 text-blue-300'
                    : 'text-slate-400 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Eye size={13} />
              </button>

              {viewMenuOpen && (
                <div className="absolute right-0 top-full z-40 mt-1 w-56 rounded-lg border border-slate-700 bg-[#2b2d30] p-1 shadow-2xl">
                  <div className="px-2 pb-1 pt-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    Отображение
                  </div>
                  <button
                    type="button"
                    title="Группировать файлы по папкам"
                    onClick={() => {
                      setViewMode('tree');
                      setViewMenuOpen(false);
                    }}
                    className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs transition ${
                      viewMode === 'tree'
                        ? 'bg-blue-600/20 text-blue-200'
                        : 'text-slate-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <FolderTree size={13} className="shrink-0" />
                    <span className="min-w-0 flex-1">Группировка по папкам</span>
                    {viewMode === 'tree' && <Check size={13} className="shrink-0" />}
                  </button>
                  <button
                    type="button"
                    title="Показать все файлы одним списком"
                    onClick={() => {
                      setViewMode('flat');
                      setViewMenuOpen(false);
                    }}
                    className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs transition ${
                      viewMode === 'flat'
                        ? 'bg-blue-600/20 text-blue-200'
                        : 'text-slate-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <List size={13} className="shrink-0" />
                    <span className="min-w-0 flex-1">Список файлов</span>
                    {viewMode === 'flat' && <Check size={13} className="shrink-0" />}
                  </button>
                  <div className="mt-1 border-t border-slate-700/60 px-2 pt-1 text-[10px] text-slate-500">
                    Ctrl+Alt+P — переключить режим
                  </div>
                </div>
              )}
            </div>
          )}
          <button
            type="button"
            title="Обновить статус Git (F5)"
            aria-label="Обновить статус Git"
            onClick={() => void refresh()}
            className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <RefreshCw size={13} className={statusRefreshing ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            title="Закрыть режим коммита (Esc)"
            aria-label="Закрыть режим коммита"
            disabled={busy}
            onClick={() => closeCommitPanel()}
            className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white disabled:cursor-default disabled:opacity-40"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {!projectId ? (
        <div className="px-3 py-3 text-xs leading-relaxed text-slate-400">
          Сначала откройте проект в панели «Проект» (Alt+1).
        </div>
      ) : statusLoading && !status ? (
        <div className="flex flex-1 items-center justify-center gap-2 p-4 text-xs text-slate-500">
          <Loader2 size={14} className="animate-spin" />
          Загрузка состояния Git…
        </div>
      ) : statusError && !status ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-center">
          <AlertCircle size={20} className="text-red-400" />
          <div className="break-words text-xs text-red-300">{statusError}</div>
          <button
            type="button"
            onClick={() => void loadStatus()}
            className="inline-flex items-center gap-1.5 rounded-md bg-red-600/80 px-2.5 py-1.5 text-[11px] font-medium text-white transition hover:bg-red-500"
          >
            <RefreshCw size={12} />
            Повторить
          </button>
        </div>
      ) : status && !status.isGitRepository ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-4 text-center">
          <GitBranch size={22} className="text-slate-500" />
          <div className="text-xs font-medium text-slate-300">
            Git не инициализирован
          </div>
          <p className="max-w-[230px] text-[11px] leading-relaxed text-slate-500">
            Инициализируйте репозиторий, чтобы отслеживать изменения и делать коммиты.
          </p>
          {statusError && (
            <div className="w-full break-words rounded-md border border-red-500/40 bg-red-950/40 px-2.5 py-1.5 text-left text-[11px] text-red-300">
              {statusError}
            </div>
          )}
          <button
            type="button"
            onClick={() => void initRepository()}
            disabled={statusLoading}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-2.5 py-1.5 text-[11px] font-semibold text-white transition hover:bg-blue-500 disabled:cursor-default disabled:opacity-50"
          >
            {statusLoading ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <GitCommitHorizontal size={13} />
            )}
            Инициализировать Git
          </button>
        </div>
      ) : (
        <>
          <div
            ref={fileListRef}
            data-commit-file-list="true"
            role="listbox"
            aria-label="Изменённые файлы"
            aria-multiselectable="true"
            tabIndex={0}
            onFocus={() => setListFocused(true)}
            onBlur={() => setListFocused(false)}
            onKeyDown={handleListKeyDown}
            className={`min-h-0 flex-1 overflow-y-auto py-1 outline-none ${
              listFocused ? 'ring-1 ring-inset ring-blue-500/40' : ''
            }`}
          >
            {entries.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center">
                <span className="flex h-9 w-9 items-center justify-center rounded-full border border-slate-700 text-emerald-400">
                  <SquareCheck size={16} />
                </span>
                <div className="text-xs font-medium text-slate-300">
                  Нет изменений для коммита
                </div>
                <div className="max-w-[220px] text-[11px] leading-relaxed text-slate-500">
                  Рабочее дерево чистое. Новые изменения появятся здесь автоматически.
                </div>
              </div>
            ) : (
              groups.map((group) => {
                const groupPaths = group.entries.map((entry) => entry.path);
                const groupState = getCheckState(groupPaths, checked);
                const groupCollapsed = collapsedGroups.has(group.id);
                const groupSelected = selectedNavKey === `group:${group.id}`;
                return (
                  <div key={group.id} role="group" aria-label={group.label}>
                    <div
                      ref={(node) => setRowRef(`group:${group.id}`, node)}
                      role="option"
                      aria-selected={groupSelected}
                      aria-expanded={!groupCollapsed}
                      onClick={() => {
                        if (viewMode === 'tree') {
                          fileListRef.current?.focus({ preventScroll: true });
                          setTreeSelectedKey(`group:${group.id}`);
                        } else {
                          toggleGroupCollapsed(group.id);
                        }
                      }}
                      onDoubleClick={(event) => {
                        event.preventDefault();
                        toggleGroupCollapsed(group.id);
                      }}
                      className={`flex h-7 cursor-pointer select-none items-center gap-1 pr-2 text-xs transition ${
                        groupSelected
                          ? 'bg-[#2e436e] text-white'
                          : 'bg-[#26282b] hover:bg-white/[0.04]'
                      }`}
                      style={{ paddingLeft: 4 }}
                    >
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-label={
                          groupCollapsed
                            ? `Развернуть группу ${group.label}`
                            : `Свернуть группу ${group.label}`
                        }
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleGroupCollapsed(group.id);
                        }}
                        onDoubleClick={(event) => event.stopPropagation()}
                        className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-slate-400 transition hover:bg-white/10 hover:text-slate-100"
                      >
                        <ChevronRight
                          size={13}
                          className={`transition-transform duration-100 ${
                            !groupCollapsed ? 'rotate-90' : ''
                          }`}
                        />
                      </button>

                      <SelectionCheckbox
                        state={groupState}
                        size={15}
                        disabled={busy}
                        title={
                          groupState === 'all'
                            ? 'Снять выбор со всех файлов группы'
                            : 'Выбрать все файлы группы'
                        }
                        label={`${
                          groupState === 'all' ? 'Снять выбор' : 'Выбрать'
                        } все файлы группы «${group.label}»`}
                        onToggle={(event) => {
                          event.stopPropagation();
                          setCheckedPaths(groupPaths, groupState !== 'all');
                        }}
                      />

                      <span
                        className={`min-w-0 truncate font-medium ${
                          groupSelected ? 'text-white' : 'text-slate-200'
                        }`}
                      >
                        {group.label}
                      </span>
                      <span className="rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-slate-400">
                        {group.entries.length}
                      </span>
                    </div>

                    {!groupCollapsed &&
                      group.rows.map((row) =>
                        row.kind === 'folder'
                          ? renderFolderRow(row)
                          : renderFileRow(row),
                      )}
                  </div>
                );
              })
            )}
          </div>

          {status?.isGitRepository && speedSearch && (
            <div
              data-commit-speed-search="true"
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
                  if (!next || !next.closest('[data-commit-speed-search="true"]')) {
                    setSpeedSearch(null);
                  }
                }}
                placeholder="Поиск по имени файла…"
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

          {entries.length > 0 && (
            <div className="flex shrink-0 flex-col gap-0.5 border-t border-black/30 px-2.5 py-1.5 text-[10px] leading-4 text-slate-500">
              <span>
                Выбрано: {checkedCount} из {entries.length}
              </span>
              <span>Стрелки, PageUp/PageDown — навигация, ←/→ — папки</span>
              <span>Пробел — выбрать файл или папку</span>
              <span>Enter / двойной клик — открыть файл</span>
              <span>Набор текста — поиск, Tab — к сообщению коммита</span>
              <span>Ctrl+A — все, Ctrl+Alt+A — в индекс</span>
              <span>Ctrl+Alt+Z — откатить отмеченные файлы</span>
              <span>Ctrl+Alt+P — список / дерево</span>
            </div>
          )}
        </>
      )}
    </div>
  );
}
