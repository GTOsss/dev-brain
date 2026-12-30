import type { GitFileStatus, ProjectEntry, ProjectGitStatusEntry } from '@/shared/types';

export interface GitTreeLookup {
  exact: Map<string, GitFileStatus>;
  ignored: Set<string>;
  aggregate: Map<string, GitFileStatus>;
}

export interface DeletedVirtualTree {
  childrenByDir: Map<string, ProjectEntry[]>;
  virtualPaths: Set<string>;
}

const STATUS_PRIORITY: Record<GitFileStatus, number> = {
  conflict: 7,
  modified: 6,
  renamed: 5,
  deleted: 4,
  untracked: 3,
  added: 2,
  ignored: 1,
};

function parentPath(relativePath: string): string {
  const index = relativePath.lastIndexOf('/');
  return index === -1 ? '' : relativePath.slice(0, index);
}

function pickStatus(
  current: GitFileStatus | undefined,
  next: GitFileStatus,
): GitFileStatus {
  if (!current) return next;
  return STATUS_PRIORITY[next] > STATUS_PRIORITY[current] ? next : current;
}

export function collectDeletedVirtualPaths(entries: ProjectGitStatusEntry[]): Set<string> {
  const paths = new Set<string>();
  for (const entry of entries) {
    if (entry.status !== 'deleted') continue;
    const path = entry.path.replace(/\/+$/, '');
    if (!path) continue;
    paths.add(path);
    let index = path.lastIndexOf('/');
    while (index !== -1) {
      paths.add(path.slice(0, index));
      index = path.lastIndexOf('/', index - 1);
    }
  }
  return paths;
}

/**
 * Строит виртуальные (отсутствующие на диске) узлы для файлов и папок,
 * которые удалены в рабочей копии, но ещё числятся в git.
 */
export function buildDeletedVirtualTree(entries: ProjectGitStatusEntry[]): DeletedVirtualTree {
  const virtualPaths = collectDeletedVirtualPaths(entries);
  const deletedPaths: string[] = [];
  const seenDeleted = new Set<string>();

  for (const entry of entries) {
    if (entry.status !== 'deleted') continue;
    const path = entry.path.replace(/\/+$/, '');
    if (!path || seenDeleted.has(path)) continue;
    seenDeleted.add(path);
    deletedPaths.push(path);
  }

  const childrenByDir = new Map<string, ProjectEntry[]>();
  if (deletedPaths.length === 0) {
    return { childrenByDir, virtualPaths };
  }

  const ancestorDirs = new Set<string>();
  for (const path of deletedPaths) {
    let index = path.lastIndexOf('/');
    while (index !== -1) {
      ancestorDirs.add(path.slice(0, index));
      index = path.lastIndexOf('/', index - 1);
    }
  }

  const entriesByPath = new Map<string, ProjectEntry>();
  const addEntry = (path: string, type: 'directory' | 'file') => {
    const existing = entriesByPath.get(path);
    if (existing?.type === 'directory') return;
    if (existing?.type === 'file' && type === 'file') return;
    entriesByPath.set(path, {
      name: path.slice(path.lastIndexOf('/') + 1),
      path,
      type,
    });
  };

  for (const path of deletedPaths) {
    addEntry(path, ancestorDirs.has(path) ? 'directory' : 'file');
  }
  for (const dir of ancestorDirs) {
    addEntry(dir, 'directory');
  }

  for (const entry of entriesByPath.values()) {
    const parent = parentPath(entry.path);
    const siblings = childrenByDir.get(parent);
    if (siblings) siblings.push(entry);
    else childrenByDir.set(parent, [entry]);
  }

  return { childrenByDir, virtualPaths };
}

export function buildGitTreeLookup(entries: ProjectGitStatusEntry[]): GitTreeLookup {
  const exact = new Map<string, GitFileStatus>();
  const ignored = new Set<string>();
  const aggregate = new Map<string, GitFileStatus>();

  for (const entry of entries) {
    const path = entry.path.replace(/\/+$/, '');
    if (!path) continue;

    if (entry.status === 'ignored') {
      ignored.add(path);
      continue;
    }

    exact.set(path, entry.status);
    const segments = path.split('/');
    for (let length = 1; length < segments.length; length += 1) {
      const dir = segments.slice(0, length).join('/');
      aggregate.set(dir, pickStatus(aggregate.get(dir), entry.status));
    }
  }

  return { exact, ignored, aggregate };
}

export function isPathIgnored(relativePath: string, ignored: Set<string>): boolean {
  if (ignored.size === 0) return false;
  if (ignored.has(relativePath)) return true;
  let index = relativePath.lastIndexOf('/');
  while (index !== -1) {
    if (ignored.has(relativePath.slice(0, index))) return true;
    index = relativePath.lastIndexOf('/', index - 1);
  }
  return false;
}

export function resolvePathGitStatus(
  relativePath: string,
  lookup: GitTreeLookup,
  type: 'file' | 'directory' = 'file',
): GitFileStatus | null {
  const exact = lookup.exact.get(relativePath);
  if (exact) return exact;

  if (isPathIgnored(relativePath, lookup.ignored)) return 'ignored';

  if (type === 'directory') {
    return lookup.aggregate.get(relativePath) ?? null;
  }
  return null;
}

export function resolveEntryGitStatus(
  entry: ProjectEntry,
  isGhost: boolean,
  lookup: GitTreeLookup,
): GitFileStatus | null {
  if (isGhost) return 'deleted';
  return resolvePathGitStatus(entry.path, lookup, entry.type);
}
