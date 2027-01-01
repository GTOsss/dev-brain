import type { TaskStatus } from '../types';

/**
 * Ctrl+Alt+A (как в WebStorm) — добавить в индекс.
 *
 * Проверяем и физический код клавиши, и символ: на русской раскладке
 * пользователь может нажать клавишу с кириллической «А» (физически KeyF)
 * или «Ф» (физически KeyA), и тогда event.key будет «а» / «ф».
 */
export function isStageToIndexShortcut(event: KeyboardEvent): boolean {
  if (!(event.ctrlKey || event.metaKey) || !event.altKey || event.shiftKey) {
    return false;
  }
  if (event.code === 'KeyA') return true;
  const key = event.key.toLowerCase();
  return key === 'a' || key === 'а' || key === 'ф';
}

/**
 * Ctrl+Shift+C (как в WebStorm) — скопировать относительный путь
 * выбранного файла или папки.
 *
 * Как и для Ctrl+Alt+A, учитываем физический код клавиши: на русской
 * раскладке KeyC даёт кириллическую «с».
 */
export function isCopyRelativePathShortcut(event: KeyboardEvent): boolean {
  if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey) {
    return false;
  }
  if (event.code === 'KeyC') return true;
  const key = event.key.toLowerCase();
  return key === 'c' || key === 'с';
}

export const GIT_ROLLBACK_SHORTCUT = 'Ctrl+Alt+Z';

/**
 * Ctrl/Cmd+Alt+Z (как в WebStorm) — откатить локальные изменения выбранных
 * файлов/папки или активного файла. Основной критерий — физический code
 * (`KeyZ`), чтобы сочетание работало на русской раскладке; `AltGraph`
 * (Ctrl+Alt на некоторых раскладках) не должен срабатывать как хоткей.
 */
export function isGitRollbackShortcut(event: KeyboardEvent): boolean {
  if (event.getModifierState('AltGraph')) return false;
  if (!(event.ctrlKey || event.metaKey) || !event.altKey || event.shiftKey) return false;
  if (event.code === 'KeyZ') return true;
  const key = event.key.toLowerCase();
  return key === 'z' || key === 'я';
}

export const COMMIT_MESSAGE_GENERATE_SHORTCUT = 'Ctrl+Alt+G';

/**
 * Ctrl/Cmd+Alt+G — сгенерировать сообщение коммита через LLM в режиме коммита.
 * Основной критерий — физический code (`KeyG`), без Shift и AltGraph.
 */
export function isGenerateCommitMessageShortcut(event: KeyboardEvent): boolean {
  if (event.getModifierState('AltGraph')) return false;
  if (!(event.ctrlKey || event.metaKey) || !event.altKey || event.shiftKey) {
    return false;
  }
  return event.code === 'KeyG';
}

export type PanelResizeDirection = 'shrink' | 'grow';

/**
 * Ctrl/Cmd+Shift+Alt+←/→ — сузить/расширить левую панель
 * (обзорщик спецификации или сайдбар активной панели).
 */
export function getPanelResizeShortcut(event: KeyboardEvent): PanelResizeDirection | null {
  if (event.getModifierState('AltGraph')) return null;
  if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || !event.altKey) {
    return null;
  }
  if (event.key === 'ArrowLeft') return 'shrink';
  if (event.key === 'ArrowRight') return 'grow';
  return null;
}

export type HarnessStepShortcutDirection = 'prev' | 'next';

/**
 * Ctrl/Cmd+Shift+Alt+↑/↓ — переход по шагам harness в открытом AI-чате.
 * Вне AI-чата то же сочетание остаётся навигацией по Git-изменениям
 * (разрешение контекста делает `AppLayout`).
 */
export function getHarnessStepShortcut(
  event: KeyboardEvent,
): HarnessStepShortcutDirection | null {
  if (event.getModifierState('AltGraph')) return null;
  if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || !event.altKey) return null;
  if (event.key === 'ArrowUp' || event.code === 'ArrowUp') return 'prev';
  if (event.key === 'ArrowDown' || event.code === 'ArrowDown') return 'next';
  return null;
}

export type SessionToolbarShortcut =
  | 'safe-mode'
  | 'auto-scroll'
  | 'unlimited-height'
  | 'always-open-actions'
  | 'worktree'
  | 'worktree-merge';

export const SESSION_SAFE_MODE_SHORTCUT = 'Alt+S';
export const SESSION_AUTO_SCROLL_SHORTCUT = 'Alt+A';
export const SESSION_UNLIMITED_HEIGHT_SHORTCUT = 'Alt+H';
export const SESSION_ALWAYS_OPEN_ACTIONS_SHORTCUT = 'Alt+R';
export const SESSION_WORKTREE_SHORTCUT = 'Alt+W';
export const SESSION_WORKTREE_MERGE_SHORTCUT = 'Alt+M';

/**
 * Alt-связки панели AI-сессий. Клавиши определяем по физическому коду,
 * чтобы сочетания работали и на русской раскладке.
 */
export function getSessionToolbarShortcut(event: KeyboardEvent): SessionToolbarShortcut | null {
  if (event.getModifierState('AltGraph')) return null;
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  switch (event.code) {
    case 'KeyS':
      return 'safe-mode';
    case 'KeyA':
      return 'auto-scroll';
    case 'KeyH':
      return 'unlimited-height';
    case 'KeyR':
      return 'always-open-actions';
    case 'KeyW':
      return 'worktree';
    case 'KeyM':
      return 'worktree-merge';
    default:
      return null;
  }
}

export type TaskStatusFilterShortcut = TaskStatus;

export const TASK_STATUS_FILTER_SHORTCUTS: Record<TaskStatus, string> = {
  draft: 'Alt+D',
  ready: 'Alt+E',
  'in-progress': 'Alt+P',
  done: 'Alt+N',
};

/** Буква-мнемоника в подписи статуса (подчёркивается при удержании Alt). */
export const TASK_STATUS_FILTER_MNEMONIC_LETTERS: Record<TaskStatus, string> = {
  draft: 'd',
  ready: 'e',
  'in-progress': 'p',
  done: 'n',
};

/** Alt+D/E/P/N — переключить статус во множественном фильтре задач (по физическому code). */
export function getTaskStatusFilterShortcut(event: KeyboardEvent): TaskStatus | null {
  if (event.getModifierState('AltGraph')) return null;
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  switch (event.code) {
    case 'KeyD':
      return 'draft';
    case 'KeyE':
      return 'ready';
    case 'KeyP':
      return 'in-progress';
    case 'KeyN':
      return 'done';
    default:
      return null;
  }
}

export const TASKS_SORT_SHORTCUT = 'Alt+T';
export const TASKS_SORT_OPEN_EVENT = 'dev-brain:tasks-open-sort';

/** Alt+T — перейти к сортировке задач и раскрыть список вариантов (режим «Задачи»). */
export function isTasksSortShortcut(event: KeyboardEvent): boolean {
  if (event.getModifierState('AltGraph')) return false;
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  return event.code === 'KeyT';
}

export const TASKS_CREATE_SHORTCUT = 'Alt+Insert';
export const TASKS_CREATE_MENU_OPEN_EVENT = 'dev-brain:tasks-open-create-menu';

/**
 * Alt+Insert в разделе «Задачи и спецификация» — открыть меню создания
 * (директория / спека / задача). AltGraph и прочие модификаторы игнорируются.
 */
export function isTasksCreateMenuShortcut(event: KeyboardEvent): boolean {
  if (event.getModifierState('AltGraph')) return false;
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  return event.code === 'Insert' || event.key === 'Insert';
}

export type EditorTabDirection = 'prev' | 'next';

/**
 * Alt+←/→ — навигация по открытым вкладкам редактора (переключение текущего файла).
 * Учитываем AltGraph, чтобы на некоторых раскладках AltGr+стрелка не переключала вкладки.
 */
export function getEditorTabNavigationShortcut(event: KeyboardEvent): EditorTabDirection | null {
  if (event.getModifierState('AltGraph')) return null;
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  if (event.key === 'ArrowLeft' || event.code === 'ArrowLeft') return 'prev';
  if (event.key === 'ArrowRight' || event.code === 'ArrowRight') return 'next';
  return null;
}

/**
 * Ctrl/Cmd+F4 — закрыть активную вкладку редактора. Глобальный перехват нужен,
 * чтобы браузер/Tauri не закрыл вкладку/окно вместо вкладки редактора.
 */
export function isCloseEditorTabShortcut(event: KeyboardEvent): boolean {
  if (event.getModifierState('AltGraph')) return false;
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return false;
  return event.code === 'F4' || event.key === 'F4';
}

export type FoldAllCommand = 'expand-all' | 'collapse-all';

/**
 * WebStorm-логика деревьев (Expand All / Collapse All):
 * Ctrl/Cmd+Numpad + / Ctrl/Cmd+= и Ctrl/Cmd+Numpad - / Ctrl/Cmd+-.
 *
 * Shift здесь не участвует: Ctrl/Cmd+Shift+± закреплён за раскрытием/сворачиванием
 * действий harness в чате AI-сессии (`getFoldAllShortcut`).
 */
export function getTreeFoldAllShortcut(event: KeyboardEvent): FoldAllCommand | null {
  if (event.getModifierState('AltGraph')) return null;
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) {
    return null;
  }
  if (
    event.code === 'NumpadAdd' ||
    event.code === 'Equal' ||
    event.key === '+' ||
    event.key === '='
  ) {
    return 'expand-all';
  }
  if (
    event.code === 'NumpadSubtract' ||
    event.code === 'Minus' ||
    event.key === '-' ||
    event.key === '_'
  ) {
    return 'collapse-all';
  }
  return null;
}

/**
 * WebStorm Expand All / Collapse All:
 * Ctrl+Shift+Numpad + / Ctrl+Shift+= и Ctrl+Shift+Numpad - / Ctrl+Shift+-.
 */
export function getFoldAllShortcut(event: KeyboardEvent): FoldAllCommand | null {
  if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey) {
    return null;
  }
  if (
    event.code === 'NumpadAdd' ||
    event.code === 'Equal' ||
    event.key === '+' ||
    event.key === '='
  ) {
    return 'expand-all';
  }
  if (
    event.code === 'NumpadSubtract' ||
    event.code === 'Minus' ||
    event.key === '-' ||
    event.key === '_'
  ) {
    return 'collapse-all';
  }
  return null;
}
