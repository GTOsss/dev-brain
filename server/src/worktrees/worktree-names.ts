/** Безопасные имена веток/слаг'ов для сессионных worktree. */

const CYRILLIC_TRANSLIT: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'kh',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'shch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
};

/** Транслитерация кириллицы в латиницу (для git-совместимых slug/scope). */
export function transliterateCyrillic(value: string): string {
  const lower = (value ?? '').toLowerCase();
  let result = '';
  for (const char of lower) {
    result += CYRILLIC_TRANSLIT[char] ?? char;
  }
  return result;
}

/** Slug из произвольной строки: транслитерация, `[a-z0-9-]`, без краевых дефисов. */
export function slugifyWorktreePart(value: string, maxLength = 40): string {
  return transliterateCyrillic(value)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');
}

/** Безопасная часть имени ветки из идентификатора. */
export function safeBranchPart(value: string): string {
  return value
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}
