import type * as Monaco from 'monaco-editor';

export interface TextMateTokenColorRule {
  scope?: string | string[];
  settings?: {
    foreground?: string;
    background?: string;
    fontStyle?: string;
  };
}

/** Правила для semantic tokens: scope — тип (и, через точку, модификаторы) из легенды LSP. */
export interface TextMateSemanticColorRule {
  scope: string;
  settings?: {
    foreground?: string;
    background?: string;
    fontStyle?: string;
  };
}

export interface TextMateTheme {
  name: string;
  type: 'dark' | 'light';
  colors: Record<string, string>;
  tokenColors: TextMateTokenColorRule[];
  semanticTokenColors?: TextMateSemanticColorRule[];
}

interface CompiledStyle {
  foreground?: string;
  background?: string;
  fontStyle?: number;
}

interface CompiledRule {
  parts: string[][];
  totalSegments: number;
  order: number;
  style: CompiledStyle;
}

interface ResolvedTokenStyle {
  foreground: string;
  background?: string;
  fontStyle: number;
}

const FONT_ITALIC = 1;
const FONT_BOLD = 2;
const FONT_UNDERLINE = 4;
const FONT_STRIKETHROUGH = 8;
const MAX_CACHE_SIZE = 100_000;
// Monaco определяет StandardTokenType (comment/string/regex) по строке токена.
const STANDARD_TOKEN_TYPE_RE = /\b(comment|string|regex|regexp)\b/;

export function normalizeThemeColor(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let value = raw.trim().replace(/^#/, '').toLowerCase();
  if (value.length === 3) {
    value = value
      .split('')
      .map((char) => char + char)
      .join('');
  }
  if (value.length === 8) value = value.slice(0, 6);
  return /^[0-9a-f]{6}$/.test(value) ? value : undefined;
}

function parseFontStyle(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  let mask = 0;
  for (const part of raw.toLowerCase().split(/\s+/)) {
    if (part === 'italic') mask |= FONT_ITALIC;
    else if (part === 'bold') mask |= FONT_BOLD;
    else if (part === 'underline') mask |= FONT_UNDERLINE;
    else if (part === 'strikethrough') mask |= FONT_STRIKETHROUGH;
  }
  return mask;
}

function fontStyleToString(mask: number): string {
  const parts: string[] = [];
  if (mask & FONT_ITALIC) parts.push('italic');
  if (mask & FONT_BOLD) parts.push('bold');
  if (mask & FONT_UNDERLINE) parts.push('underline');
  if (mask & FONT_STRIKETHROUGH) parts.push('strikethrough');
  return parts.join(' ');
}

/**
 * Имя синтетического токена Monaco, однозначно кодирующее итоговый стиль.
 * Monaco standalone не умеет сопоставлять пробельный стек TextMate-скоупов,
 * поэтому мы матчим его сами и отдаём в Monaco готовый «плоский» токен.
 */
function encodeStyleToken(style: ResolvedTokenStyle): string {
  const foreground = style.foreground.replace(/^#/, '').toLowerCase();
  const background = style.background ? style.background.replace(/^#/, '').toLowerCase() : 'x';
  return `tm_${foreground}_${background}_${style.fontStyle.toString(16)}`;
}

function compileStyle(settings: TextMateTokenColorRule['settings']): CompiledStyle {
  return {
    foreground: normalizeThemeColor(settings?.foreground),
    background: normalizeThemeColor(settings?.background),
    fontStyle: parseFontStyle(settings?.fontStyle),
  };
}

function parseSelectors(raw: string | string[] | undefined): string[][][] {
  if (!raw) return [];
  const values = Array.isArray(raw) ? raw : [raw];
  const result: string[][][] = [];
  for (const value of values) {
    for (const piece of String(value).split(',')) {
      const selector = piece.trim();
      if (!selector) continue;
      const parts = selector
        .split(/\s+/)
        .filter(Boolean)
        .map((part) => part.split('.').filter(Boolean));
      if (parts.length > 0 && parts.every((part) => part.length > 0)) result.push(parts);
    }
  }
  return result;
}

function scopeMatchesSelector(scopeSegments: string[], selectorSegments: string[]): boolean {
  if (selectorSegments.length > scopeSegments.length) return false;
  for (let index = 0; index < selectorSegments.length; index += 1) {
    if (scopeSegments[index] !== selectorSegments[index]) return false;
  }
  return true;
}

function selectorMatchesEndingAt(
  scopes: string[][],
  parts: string[][],
  partIndex: number,
  scopeIndex: number,
): boolean {
  if (!scopeMatchesSelector(scopes[scopeIndex], parts[partIndex])) return false;
  if (partIndex === 0) return true;
  for (let previous = scopeIndex - 1; previous >= partIndex - 1; previous -= 1) {
    if (selectorMatchesEndingAt(scopes, parts, partIndex - 1, previous)) return true;
  }
  return false;
}

/** Возвращает индекс самого глубокого scope стека, на котором заканчивается селектор. */
function findSelectorEnd(scopes: string[][], parts: string[][]): number {
  if (scopes.length === 0 || parts.length === 0 || parts.length > scopes.length) return -1;
  for (let end = scopes.length - 1; end >= parts.length - 1; end -= 1) {
    if (selectorMatchesEndingAt(scopes, parts, parts.length - 1, end)) return end;
  }
  return -1;
}

/**
 * Сопоставляет TextMate-стек скоупов токена с правилами темы (по полноценной
 * семантике селекторов, с наследованием стиля от внешних скоупов) и выдаёт
 * синтетический токен для Monaco.
 */
export class TextMateThemeMatcher {
  private readonly rules: CompiledRule[];
  private readonly baseForeground: string;
  private readonly cache = new Map<string, string>();

  constructor(theme: TextMateTheme) {
    this.baseForeground = normalizeThemeColor(theme.colors['editor.foreground']) ?? 'd5d0e0';
    const rules: CompiledRule[] = [];
    let order = 0;
    for (const entry of theme.tokenColors) {
      const style = compileStyle(entry.settings);
      if (style.foreground === undefined && style.background === undefined && style.fontStyle === undefined) {
        continue;
      }
      for (const parts of parseSelectors(entry.scope)) {
        rules.push({
          parts,
          totalSegments: parts.reduce((sum, part) => sum + part.length, 0),
          order: order++,
          style,
        });
      }
    }
    this.rules = rules;
  }

  matchScopes(scopes: readonly string[]): string {
    return this.matchScopeString(scopes.join(' '));
  }

  matchScopeString(scopeStack: string): string {
    const cached = this.cache.get(scopeStack);
    if (cached !== undefined) return cached;
    const scopes = scopeStack
      .split(/\s+/)
      .filter(Boolean)
      .map((scope) => scope.split('.').filter(Boolean));
    const result = this.resolve(scopes);
    // Синтетический токен стиля не содержит слов comment/string, поэтому Monaco
    // не распознаёт комментарии и строки. Добавляем суффикс сегментом после точки,
    // чтобы не сломать сопоставление с правилом synthetic-темы.
    const standardType = STANDARD_TOKEN_TYPE_RE.exec(scopeStack)?.[1];
    const token = standardType ? `${result}.${standardType}` : result;
    if (this.cache.size >= MAX_CACHE_SIZE) this.cache.clear();
    this.cache.set(scopeStack, token);
    return token;
  }

  clearCache() {
    this.cache.clear();
  }

  private resolve(scopeSegments: string[][]): string {
    const matches: Array<{
      end: number;
      parts: number;
      segments: number;
      order: number;
      style: CompiledStyle;
    }> = [];
    for (const rule of this.rules) {
      const end = findSelectorEnd(scopeSegments, rule.parts);
      if (end < 0) continue;
      matches.push({
        end,
        parts: rule.parts.length,
        segments: rule.totalSegments,
        order: rule.order,
        style: rule.style,
      });
    }
    matches.sort(
      (left, right) =>
        left.end - right.end ||
        left.parts - right.parts ||
        left.segments - right.segments ||
        left.order - right.order,
    );
    let foreground = this.baseForeground;
    let background: string | undefined;
    let fontStyle = 0;
    for (const match of matches) {
      if (match.style.foreground !== undefined) foreground = match.style.foreground;
      if (match.style.background !== undefined) background = match.style.background;
      if (match.style.fontStyle !== undefined) fontStyle = match.style.fontStyle;
    }
    return encodeStyleToken({ foreground, background, fontStyle });
  }
}

/**
 * Генерирует правила темы Monaco для всех возможных комбинаций цветов/стилей,
 * которые может вернуть TextMateThemeMatcher.
 */
export function buildSyntheticStyleRules(theme: TextMateTheme): Monaco.editor.ITokenThemeRule[] {
  const foregrounds = new Set<string>();
  const backgrounds = new Set<string>();
  const defaultForeground = normalizeThemeColor(theme.colors['editor.foreground']) ?? 'd5d0e0';
  foregrounds.add(defaultForeground);

  const collect = (settings: TextMateTokenColorRule['settings']) => {
    const foreground = normalizeThemeColor(settings?.foreground);
    const background = normalizeThemeColor(settings?.background);
    if (foreground) foregrounds.add(foreground);
    if (background) backgrounds.add(background);
  };
  for (const entry of theme.tokenColors) collect(entry.settings);
  for (const entry of theme.semanticTokenColors ?? []) collect(entry.settings);

  const backgroundOptions: Array<string | undefined> = [undefined, ...backgrounds];
  const rules: Monaco.editor.ITokenThemeRule[] = [];
  for (const foreground of foregrounds) {
    for (const background of backgroundOptions) {
      for (let fontStyle = 0; fontStyle < 16; fontStyle += 1) {
        const fontStyleText = fontStyleToString(fontStyle);
        rules.push({
          token: encodeStyleToken({ foreground, background, fontStyle }),
          foreground,
          ...(background ? { background } : {}),
          ...(fontStyleText ? { fontStyle: fontStyleText } : {}),
        });
      }
    }
  }
  return rules;
}

/**
 * Правила Monaco для semantic tokens. Monaco ищет их по строке
 * `type.modifier1.modifier2`, поэтому общие правила типов должны идти раньше
 * правил с модификаторами.
 */
export function buildSemanticTokenRules(theme: TextMateTheme): Monaco.editor.ITokenThemeRule[] {
  const rules: Monaco.editor.ITokenThemeRule[] = [];
  for (const entry of theme.semanticTokenColors ?? []) {
    const settings = compileStyle(entry.settings);
    if (settings.foreground === undefined && settings.background === undefined && settings.fontStyle === undefined) {
      continue;
    }
    const fontStyleText = settings.fontStyle !== undefined ? fontStyleToString(settings.fontStyle) : undefined;
    for (const scope of entry.scope.split(',')) {
      const token = scope.trim();
      if (!token) continue;
      rules.push({
        token,
        ...(settings.foreground ? { foreground: settings.foreground } : {}),
        ...(settings.background ? { background: settings.background } : {}),
        ...(fontStyleText ? { fontStyle: fontStyleText } : {}),
      });
    }
  }
  return rules;
}
