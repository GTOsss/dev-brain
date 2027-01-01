/**
 * Чистые правила создания сущностей раздела «Задачи и спецификация»:
 * меню выбора (директория / спека / задача) и валидация путей `.spec/`.
 * Модель `.spec/` двухуровневая: `<раздел>/<файл>.md`, без вложенных каталогов.
 */

export type TasksCreateEntity = 'directory' | 'spec' | 'task';

export interface TasksCreateMenuItem {
  id: TasksCreateEntity;
  label: string;
  hint: string;
}

/** Пункты меню Alt+Insert / кнопки «+» в разделе «Задачи и спецификация». */
export const TASKS_CREATE_MENU_ITEMS: readonly TasksCreateMenuItem[] = [
  { id: 'directory', label: 'Директория…', hint: 'Новый раздел в .spec/' },
  { id: 'spec', label: 'Спека…', hint: 'Файл .md в разделе .spec/' },
  { id: 'task', label: 'Задача', hint: 'Новая задача в .task-manager/' },
];

/** Убирает ведущие `.spec/` и `/`, нормализует слэши. */
function stripSpecPrefix(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/?\.spec\//i, '')
    .replace(/^\/+/, '');
}

const BAD_SEGMENT_CHARS = /[<>:"|?*\u0000-\u001f]/;

function validateSegment(segment: string, kindLabel: string): string | null {
  if (!segment || segment === '.' || segment === '..') {
    return `Некорректное имя ${kindLabel}`;
  }
  if (BAD_SEGMENT_CHARS.test(segment)) {
    return `Имя ${kindLabel} содержит недопустимые символы`;
  }
  return null;
}

/**
 * Раздел `.spec/` для предзаполнения диалога спеки по курсору дерева:
 * подсказка — имя раздела (`8-ai-сессии`) или путь файла (`8-ai-сессии/8-4-....md`).
 */
export function getSpecCreateBaseSection(hint: string | null | undefined): string | null {
  if (typeof hint !== 'string') return null;
  const normalized = stripSpecPrefix(hint);
  if (!normalized) return null;
  const section = normalized.split('/')[0]?.trim() ?? '';
  if (validateSegment(section, 'раздела')) return null;
  return section;
}

/** Предзаполненный текст диалога: для спеки — `<раздел>/`, если курсор на узле дерева. */
export function getSpecCreateInitialName(
  kind: Exclude<TasksCreateEntity, 'task'>,
  hint: string | null | undefined,
): string {
  if (kind !== 'spec') return '';
  const section = getSpecCreateBaseSection(hint);
  return section ? `${section}/` : '';
}

export type SpecFileCreateResult =
  | {
      ok: true;
      section: string;
      fileName: string;
      /** Путь относительно `.spec/`: `<раздел>/<файл>.md`. */
      relativePath: string;
      /** Путь относительно корня проекта: `.spec/<раздел>/<файл>.md`. */
      projectPath: string;
    }
  | { ok: false; error: string };

/**
 * Разбирает имя файла спецификации: `<раздел>/<файл>.md` или `<файл>` при известном
 * разделе (`baseSection`). Расширение `.md` добавляется автоматически. Вложенные пути
 * (`раздел/подпапка/файл.md`) отклоняются с понятной ошибкой — дерево `.spec/` двухуровневое.
 */
export function parseSpecFileCreateInput(
  rawInput: unknown,
  baseSection?: string | null,
): SpecFileCreateResult {
  const raw = typeof rawInput === 'string' ? rawInput : '';
  const normalized = stripSpecPrefix(raw);
  if (!normalized) return { ok: false, error: 'Введите имя файла спецификации' };

  const parts = normalized.split('/').map((part) => part.trim());
  if (parts.some((part) => part === '')) {
    return { ok: false, error: 'Некорректный путь: пустое имя раздела или файла' };
  }
  if (parts.length > 2) {
    return {
      ok: false,
      error:
        'Поддерживается только два уровня: <раздел>/<файл>.md — вложенные папки в .spec/ не поддерживаются',
    };
  }

  let section: string;
  let filePart: string;
  if (parts.length === 1) {
    const base = typeof baseSection === 'string' ? baseSection.trim() : '';
    if (!base) {
      return { ok: false, error: 'Укажите раздел: <раздел>/<файл>.md' };
    }
    if (base.includes('/')) {
      return { ok: false, error: 'Некорректный раздел спецификации' };
    }
    section = base;
    filePart = parts[0];
  } else {
    section = parts[0];
    filePart = parts[1];
  }

  const sectionError = validateSegment(section, 'раздела');
  if (sectionError) return { ok: false, error: sectionError };

  const fileName = /\.md$/i.test(filePart) ? filePart : `${filePart}.md`;
  const stem = fileName.replace(/\.md$/i, '');
  if (!stem || stem === '.' || stem === '..') {
    return { ok: false, error: 'Некорректное имя файла спецификации' };
  }
  const fileError = validateSegment(fileName, 'файла');
  if (fileError) return { ok: false, error: fileError };

  const relativePath = `${section}/${fileName}`;
  return {
    ok: true,
    section,
    fileName,
    relativePath,
    projectPath: `.spec/${relativePath}`,
  };
}

export type SpecDirectoryCreateResult =
  | {
      ok: true;
      /** Имя раздела — каталог верхнего уровня `.spec/`. */
      name: string;
      /** Путь относительно корня проекта: `.spec/<имя>`. */
      projectPath: string;
    }
  | { ok: false; error: string };

/**
 * Разбирает имя нового раздела `.spec/`. Разрешён только один уровень:
 * вложенные пути (`раздел/подпапка`) не поддерживаются моделью дерева.
 */
export function parseSpecDirectoryCreateInput(rawInput: unknown): SpecDirectoryCreateResult {
  const raw = typeof rawInput === 'string' ? rawInput : '';
  const normalized = stripSpecPrefix(raw);
  if (!normalized) return { ok: false, error: 'Введите имя раздела спецификации' };
  if (normalized.includes('/')) {
    return {
      ok: false,
      error:
        'Раздел спецификации — один уровень: введите имя каталога в .spec/ без «/»',
    };
  }
  const name = normalized.trim();
  const nameError = validateSegment(name, 'раздела');
  if (nameError) return { ok: false, error: nameError };
  return {
    ok: true,
    name,
    projectPath: `.spec/${name}`,
  };
}
