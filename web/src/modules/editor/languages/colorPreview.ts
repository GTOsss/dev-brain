import type * as Monaco from 'monaco-editor';
import { monaco } from '../monaco/setup';
import { TAILWIND_PALETTE } from './tailwindPalette';

export interface PreviewColor {
  red: number;
  green: number;
  blue: number;
  alpha: number;
}

export interface ColorTokenMatch {
  /** Смещение начала токена в строке (0-based). */
  start: number;
  /** Смещение конца токена в строке (0-based, exclusive). */
  end: number;
  color: PreviewColor;
}

const TAILWIND_UTILITIES =
  'bg|text|border(?:-[xytrblse])?|ring(?:-offset)?|outline|divide(?:-[xy])?|decoration|from|via|to|fill|stroke|shadow|accent|caret|placeholder';

// Цветовые классы Tailwind: bg-red-500, text-slate-400, bg-[#1e1f22], hover:border-blue-500/50.
// Group "base" намеренно не включает префикс варианта (hover:) и модификатор прозрачности (/50),
// чтобы декорация стояла перед самим цветовым классом и не мешала его редактированию.
const TAILWIND_COLOR_RE = new RegExp(
  `(?<![\\w-])(?:[a-zA-Z0-9_-]+:)*(?<base>(?:${TAILWIND_UTILITIES})-(?:\\[[^\\]\\s]+\\]|[a-z]+(?:-\\d{2,3})?))(?:/\\d{1,3})?(?![\\w-])`,
  'gi',
);

const TAILWIND_UTILITY_PREFIX_RE = new RegExp(`^(?:${TAILWIND_UTILITIES})-`, 'i');

// Hex (#rgb, #rgba, #rrggbb, #rrggbbaa) и функциональные записи rgb()/rgba()/hsl()/hsla().
const COLOR_LITERAL_RE =
  /(?<![\w])(?:#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-fA-F])|(?:rgba?|hsla?)\([^()\n]{3,120}\))/g;

const COLOR_PREVIEW_LANGUAGES = new Set([
  'javascript',
  'javascriptreact',
  'typescript',
  'typescriptreact',
  'css',
  'scss',
  'less',
  'html',
  'vue',
  'svelte',
  'astro',
]);

const registeredColorProviders = new Set<string>();

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function parseHexColor(raw: string): PreviewColor | null {
  let hex = raw.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{3,4}$|^[0-9a-fA-F]{6}$|^[0-9a-fA-F]{8}$/.test(hex)) return null;
  if (hex.length === 3 || hex.length === 4) {
    hex = hex
      .split('')
      .map((char) => char + char)
      .join('');
  }
  const red = parseInt(hex.slice(0, 2), 16) / 255;
  const green = parseInt(hex.slice(2, 4), 16) / 255;
  const blue = parseInt(hex.slice(4, 6), 16) / 255;
  const alpha = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
  return { red, green, blue, alpha };
}

function parseAlphaToken(token: string | undefined): number {
  if (token === undefined) return 1;
  const value = token.trim();
  if (!value) return 1;
  const parsed = value.endsWith('%') ? parseFloat(value) / 100 : parseFloat(value);
  return Number.isFinite(parsed) ? clamp(parsed, 0, 1) : 1;
}

function parseRgbColor(raw: string): PreviewColor | null {
  const open = raw.indexOf('(');
  const close = raw.lastIndexOf(')');
  if (open < 0 || close <= open) return null;
  const inner = raw.slice(open + 1, close).trim();
  if (!inner) return null;
  const parts = inner.includes(',')
    ? inner.split(',').map((part) => part.trim()).filter(Boolean)
    : inner.split(/\s*\/\s*|\s+/).filter(Boolean);
  if (parts.length < 3) return null;
  const channel = (token: string, max: number) => {
    const parsed = parseFloat(token);
    if (!Number.isFinite(parsed)) return null;
    return clamp(token.endsWith('%') ? parsed / 100 : parsed / max, 0, 1);
  };
  const red = channel(parts[0], 255);
  const green = channel(parts[1], 255);
  const blue = channel(parts[2], 255);
  if (red === null || green === null || blue === null) return null;
  return { red, green, blue, alpha: parseAlphaToken(parts[3]) };
}

function hslToRgb(hueDegrees: number, saturation: number, lightness: number): PreviewColor {
  const hue = (((hueDegrees % 360) + 360) % 360) / 360;
  const s = clamp(saturation, 0, 1);
  const l = clamp(lightness, 0, 1);
  if (s === 0) {
    return { red: l, green: l, blue: l, alpha: 1 };
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hueToChannel = (t: number) => {
    let normalized = t;
    if (normalized < 0) normalized += 1;
    if (normalized > 1) normalized -= 1;
    if (normalized < 1 / 6) return p + (q - p) * 6 * normalized;
    if (normalized < 1 / 2) return q;
    if (normalized < 2 / 3) return p + (q - p) * (2 / 3 - normalized) * 6;
    return p;
  };
  return {
    red: hueToChannel(hue + 1 / 3),
    green: hueToChannel(hue),
    blue: hueToChannel(hue - 1 / 3),
    alpha: 1,
  };
}

function parseHueToken(token: string): number | null {
  const value = token.trim().toLowerCase();
  const parsed = parseFloat(value);
  if (!Number.isFinite(parsed)) return null;
  if (value.endsWith('turn')) return parsed * 360;
  if (value.endsWith('rad')) return (parsed * 180) / Math.PI;
  if (value.endsWith('grad')) return parsed * 0.9;
  return parsed;
}

function parseHslColor(raw: string): PreviewColor | null {
  const open = raw.indexOf('(');
  const close = raw.lastIndexOf(')');
  if (open < 0 || close <= open) return null;
  const inner = raw.slice(open + 1, close).trim();
  if (!inner) return null;
  const parts = inner.includes(',')
    ? inner.split(',').map((part) => part.trim()).filter(Boolean)
    : inner.split(/\s*\/\s*|\s+/).filter(Boolean);
  if (parts.length < 3) return null;
  const hue = parseHueToken(parts[0]);
  const saturation = parseFloat(parts[1]);
  const lightness = parseFloat(parts[2]);
  if (hue === null || !Number.isFinite(saturation) || !Number.isFinite(lightness)) return null;
  const color = hslToRgb(hue, saturation / 100, lightness / 100);
  color.alpha = parseAlphaToken(parts[3]);
  return color;
}

export function parseColorLiteral(raw: string): PreviewColor | null {
  const value = raw.trim();
  if (!value) return null;
  if (value.startsWith('#')) return parseHexColor(value);
  if (/^rgba?\(/i.test(value)) return parseRgbColor(value);
  if (/^hsla?\(/i.test(value)) return parseHslColor(value);
  return null;
}

function resolveTailwindColor(base: string): PreviewColor | null {
  const value = base.replace(TAILWIND_UTILITY_PREFIX_RE, '');
  if (!value) return null;
  if (value.startsWith('[') && value.endsWith(']')) {
    const arbitrary = value.slice(1, -1).replace(/_/g, ' ');
    return parseColorLiteral(arbitrary);
  }
  const paletteHex = TAILWIND_PALETTE[value.toLowerCase()];
  return paletteHex ? parseHexColor(paletteHex) : null;
}

/** Находит в строке цвета: hex/rgb/hsl и цветовые классы Tailwind. */
export function findColorTokens(line: string): ColorTokenMatch[] {
  const tokens: ColorTokenMatch[] = [];

  TAILWIND_COLOR_RE.lastIndex = 0;
  let tailwindMatch: RegExpExecArray | null;
  while ((tailwindMatch = TAILWIND_COLOR_RE.exec(line)) !== null) {
    const base = tailwindMatch.groups?.base ?? '';
    if (!base) continue;
    const color = resolveTailwindColor(base);
    if (!color) continue;
    const baseOffset = tailwindMatch[0].lastIndexOf(base);
    const start = tailwindMatch.index + baseOffset;
    tokens.push({ start, end: start + base.length, color });
  }

  COLOR_LITERAL_RE.lastIndex = 0;
  let literalMatch: RegExpExecArray | null;
  while ((literalMatch = COLOR_LITERAL_RE.exec(line)) !== null) {
    const raw = literalMatch[0];
    const start = literalMatch.index;
    const end = start + raw.length;
    // Hex/rgb внутри bg-[#1e1f22] уже покрыт цветовым классом — не дублируем декорацию.
    if (tokens.some((token) => start < token.end && end > token.start)) continue;
    const color = parseColorLiteral(raw);
    if (!color) continue;
    tokens.push({ start, end, color });
  }

  tokens.sort((left, right) => left.start - right.start);
  return tokens;
}

function toHexByte(value: number): string {
  return Math.round(clamp(value, 0, 1) * 255)
    .toString(16)
    .padStart(2, '0');
}

export function colorToHex(color: PreviewColor, includeAlpha = color.alpha < 0.999): string {
  const base = `#${toHexByte(color.red)}${toHexByte(color.green)}${toHexByte(color.blue)}`;
  return includeAlpha ? `${base}${toHexByte(color.alpha)}` : base;
}

function toRgbString(color: PreviewColor, keepAlpha: boolean): string {
  const red = Math.round(clamp(color.red, 0, 1) * 255);
  const green = Math.round(clamp(color.green, 0, 1) * 255);
  const blue = Math.round(clamp(color.blue, 0, 1) * 255);
  const alpha = Math.round(clamp(color.alpha, 0, 1) * 1000) / 1000;
  const includeAlpha = keepAlpha || color.alpha < 0.999;
  return includeAlpha
    ? `rgba(${red}, ${green}, ${blue}, ${alpha})`
    : `rgb(${red}, ${green}, ${blue})`;
}

function rgbToHsl(color: PreviewColor): { hue: number; saturation: number; lightness: number } {
  const r = clamp(color.red, 0, 1);
  const g = clamp(color.green, 0, 1);
  const b = clamp(color.blue, 0, 1);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  const delta = max - min;
  if (delta === 0) return { hue: 0, saturation: 0, lightness };
  const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let hue: number;
  if (max === r) hue = (g - b) / delta + (g < b ? 6 : 0);
  else if (max === g) hue = (b - r) / delta + 2;
  else hue = (r - g) / delta + 4;
  return { hue: hue * 60, saturation, lightness };
}

function toHslString(color: PreviewColor, keepAlpha: boolean): string {
  const hsl = rgbToHsl(color);
  const hue = Math.round(hsl.hue);
  const saturation = Math.round(hsl.saturation * 100);
  const lightness = Math.round(hsl.lightness * 100);
  const alpha = Math.round(clamp(color.alpha, 0, 1) * 1000) / 1000;
  const includeAlpha = keepAlpha || color.alpha < 0.999;
  return includeAlpha
    ? `hsla(${hue}, ${saturation}%, ${lightness}%, ${alpha})`
    : `hsl(${hue}, ${saturation}%, ${lightness}%)`;
}

function buildReplacementText(text: string, color: PreviewColor, hex: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('#')) return hex;
  if (/^rgba?\(/i.test(trimmed)) return toRgbString(color, /^rgba\(/i.test(trimmed));
  if (/^hsla?\(/i.test(trimmed)) return toHslString(color, /^hsla\(/i.test(trimmed));
  const utilityMatch = TAILWIND_UTILITY_PREFIX_RE.exec(trimmed);
  if (utilityMatch) return `${utilityMatch[0]}[${hex}]`;
  return null;
}

function provideDocumentColors(
  model: Monaco.editor.ITextModel,
  token: Monaco.CancellationToken,
): Monaco.languages.IColorInformation[] {
  if (model.getValueLength() > 2_000_000) return [];
  const result: Monaco.languages.IColorInformation[] = [];
  const lines = model.getLinesContent();
  for (let index = 0; index < lines.length; index += 1) {
    if (token.isCancellationRequested) break;
    const line = lines[index];
    if (!line || line.indexOf('#') < 0 && !/[a-z]-/i.test(line) && line.indexOf('(') < 0) continue;
    const matches = findColorTokens(line);
    for (const match of matches) {
      result.push({
        range: new monaco.Range(index + 1, match.start + 1, index + 1, match.end + 1),
        color: match.color,
      });
    }
  }
  return result;
}

function provideColorPresentations(
  model: Monaco.editor.ITextModel,
  colorInfo: Monaco.languages.IColorInformation,
): Monaco.languages.IColorPresentation[] {
  const text = model.getValueInRange(colorInfo.range);
  const hex = colorToHex(colorInfo.color as PreviewColor);
  const replacement = buildReplacementText(text, colorInfo.color as PreviewColor, hex);
  if (!replacement) return [];
  return [
    {
      label: hex,
      textEdit: { range: colorInfo.range, text: replacement },
    },
  ];
}

/**
 * Подключает предпросмотр цветов (аналог WebStorm): цветные квадратики перед
 * hex/rgb/hsl-значениями и цветовыми классами Tailwind (text-slate-400, bg-[#1e1f22]).
 */
export function registerColorPreview(languageId: string) {
  if (!COLOR_PREVIEW_LANGUAGES.has(languageId)) return;
  if (registeredColorProviders.has(languageId)) return;
  registeredColorProviders.add(languageId);
  try {
    monaco.languages.registerColorProvider(languageId, {
      provideDocumentColors,
      provideColorPresentations,
    });
  } catch (error) {
    console.warn(`[colors] Не удалось зарегистрировать предпросмотр цветов для ${languageId}`, error);
  }
}
