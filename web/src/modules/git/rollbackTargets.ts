import type { ProjectGitStatusEntry } from '@/shared/types';
import { useProjectsStore } from '@/modules/projects/store';
import { useFileTreeStore } from '@/modules/projects/fileTreeStore';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { useEditorStore } from '@/modules/editor/store';
import { useSpecStore } from '@/modules/spec/store';
import { useTasksStore } from '@/modules/tasks/store';
import { useGitCommitStore } from '@/modules/git/store';
import { useGitHistoryStore } from '@/modules/git/historyStore';

export type RollbackSource = 'commit' | 'explorer-tree' | 'editor' | 'tasks' | 'history';

export interface RollbackTargetRef {
  path: string;
  kind: 'file' | 'directory';
}

export interface ResolvedRollbackTarget {
  projectId: string;
  paths: string[];
  source: RollbackSource;
}

/**
 * Собирает пути изменённых файлов Git под выбранным файлом/папкой/корнем.
 * Возвращает именно `entry.path` из текущего статуса — сервер `git-rollback`
 * ищет цели по этому списку (переименование обрабатывает по `oldPath`).
 */
export function collectRollbackPaths(
  entries: ProjectGitStatusEntry[],
  target: RollbackTargetRef,
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const matches = (candidate: string) => {
    if (target.kind === 'file') return candidate === target.path;
    if (!target.path) return true;
    return candidate === target.path || candidate.startsWith(`${target.path}/`);
  };
  for (const entry of entries) {
    if (entry.status === 'ignored') continue;
    if (!matches(entry.path) && !(entry.oldPath && matches(entry.oldPath))) continue;
    if (seen.has(entry.path)) continue;
    seen.add(entry.path);
    result.push(entry.path);
  }
  return result;
}

function activeElement(): HTMLElement | null {
  return document.activeElement instanceof HTMLElement ? document.activeElement : null;
}

/**
 * Определяет цель отката по активному разделу и фокусу (как Rollback в WebStorm):
 * режим коммита — отмеченные файлы; дерево проекта — выбранный файл/папка/корень,
 * редактор — активный файл; «Задачи и спецификация» — строка под курсором в дереве
 * или открытый файл; история Git — выбранный файл коммита (его локальные изменения).
 * `paths` может быть пустым — это значит, что у выбранного объекта нет локальных
 * изменений (вызывающий покажет предупреждение).
 */
export function resolveRollbackTarget(): ResolvedRollbackTarget | null {
  const projectId = useProjectsStore.getState().activeProjectId;
  if (!projectId) return null;
  const workspace = useWorkspaceStore.getState();
  const tree = useFileTreeStore.getState();
  const entries = tree.gitEntries;
  const activeEl = activeElement();

  if (workspace.activePanel === 'commit') {
    if (!workspace.sidebarVisible) return null;
    const commit = useGitCommitStore.getState();
    const paths = commit.status
      ? commit.status.entries
          .filter((entry) => commit.checked[entry.path])
          .map((entry) => entry.path)
      : [];
    return { projectId, paths, source: 'commit' };
  }

  if (workspace.activePanel === 'explorer') {
    const treeFocused = Boolean(
      activeEl?.closest('[role="tree"][aria-label="Файлы проекта"]'),
    );
    if (treeFocused && tree.selectedPath !== null) {
      const kind = tree.selectedType === 'file' ? 'file' : 'directory';
      return {
        projectId,
        paths: collectRollbackPaths(entries, { path: tree.selectedPath, kind }),
        source: 'explorer-tree',
      };
    }
    const editor = useEditorStore.getState();
    const activeTab =
      editor.tabs.find((tab) => tab.uri === editor.activeUri) ?? null;
    if (activeTab?.relativePath) {
      return {
        projectId,
        paths: collectRollbackPaths(entries, {
          path: activeTab.relativePath,
          kind: 'file',
        }),
        source: 'editor',
      };
    }
    if (tree.selectedPath !== null) {
      const kind = tree.selectedType === 'file' ? 'file' : 'directory';
      return {
        projectId,
        paths: collectRollbackPaths(entries, { path: tree.selectedPath, kind }),
        source: 'explorer-tree',
      };
    }
    return null;
  }

  if (workspace.activePanel === 'tasks') {
    const sidebar = document.querySelector<HTMLElement>('[data-tasks-panel="true"]');
    const focusInSidebar = Boolean(
      activeEl && sidebar && sidebar.contains(activeEl),
    );
    if (focusInSidebar) {
      const list = document.querySelector<HTMLElement>('[data-tasks-list="true"]');
      const path = list?.getAttribute('data-tasks-cursor-path') ?? null;
      if (!path) return null;
      const kind =
        list?.getAttribute('data-tasks-cursor-kind') === 'directory'
          ? 'directory'
          : 'file';
      return {
        projectId,
        paths: collectRollbackPaths(entries, { path, kind }),
        source: 'tasks',
      };
    }
    if (workspace.tasksMainView === 'spec') {
      const selected = useSpecStore.getState().selectedPath;
      if (!selected) return null;
      const path = selected.startsWith('.spec/') ? selected : `.spec/${selected}`;
      return {
        projectId,
        paths: collectRollbackPaths(entries, { path, kind: 'file' }),
        source: 'tasks',
      };
    }
    const editor = useEditorStore.getState();
    const activeTab =
      editor.tabs.find((tab) => tab.uri === editor.activeUri) ?? null;
    const tasks = useTasksStore.getState();
    const selectedTask =
      tasks.tasks.find((task) => task.id === tasks.selectedTaskId) ?? null;
    if (!selectedTask) return null;
    const activeTaskPath =
      activeTab?.relativePath?.startsWith('.task-manager/')
        ? activeTab.relativePath
        : null;
    const path = activeTaskPath ?? selectedTask.path;
    return {
      projectId,
      paths: collectRollbackPaths(entries, { path, kind: 'file' }),
      source: 'tasks',
    };
  }

  if (workspace.activePanel === 'history') {
    if (!workspace.sidebarVisible) return null;
    if (activeEl?.closest('[data-git-history-list="true"]')) return null;
    const activePath = useGitHistoryStore.getState().activePath;
    if (!activePath) return null;
    return {
      projectId,
      paths: collectRollbackPaths(entries, { path: activePath, kind: 'file' }),
      source: 'history',
    };
  }

  return null;
}
