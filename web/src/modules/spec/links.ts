import type { ProjectSpecFile, ProjectSpecSection } from '@/shared/types';

/** Нормализует путь внутри `.spec/` (убирает ведущие `.spec/`, `/.spec/`, слэши). */
export function normalizeSpecRelativePath(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/?\.spec\//, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
}

export type ResolvedSpecLink =
  | { kind: 'file'; section: ProjectSpecSection; file: ProjectSpecFile; relativePath: string }
  | { kind: 'section'; section: ProjectSpecSection; relativePath: string };

/** Находит путь задачи (`<раздел>` или `<раздел>/<файл>.md`) в текущем дереве `.spec/`. */
export function resolveSpecLink(
  sections: ProjectSpecSection[],
  raw: unknown,
): ResolvedSpecLink | null {
  const relativePath = normalizeSpecRelativePath(raw);
  if (!relativePath) return null;
  for (const section of sections) {
    if (section.name === relativePath) {
      return { kind: 'section', section, relativePath };
    }
    const file = section.files.find((item) => item.relativePath === relativePath);
    if (file) {
      return { kind: 'file', section, file, relativePath };
    }
  }
  return null;
}

export function findFirstSpecFile(sections: ProjectSpecSection[]): ProjectSpecFile | null {
  for (const section of sections) {
    if (section.files.length > 0) return section.files[0];
  }
  return null;
}
