/**
 * Парсер JSONC (JSON с комментариями и висячими запятыми) — формат, в котором
 * VS Code хранит language-configuration и .code-snippets.
 */
export function parseJsonc<T = any>(text: string): T {
  const withoutComments = stripComments(text);
  const withoutTrailingCommas = stripTrailingCommas(withoutComments);
  return JSON.parse(withoutTrailingCommas) as T;
}

function stripComments(text: string): string {
  let result = '';
  let index = 0;
  let inString = false;
  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];
    if (inString) {
      result += char;
      if (char === '\\') {
        if (index + 1 < text.length) {
          result += text[index + 1];
          index += 2;
          continue;
        }
      } else if (char === '"') {
        inString = false;
      }
      index += 1;
      continue;
    }
    if (char === '"') {
      inString = true;
      result += char;
      index += 1;
      continue;
    }
    if (char === '/' && next === '/') {
      index += 2;
      while (index < text.length && text[index] !== '\n') index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      index += 2;
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) {
        if (text[index] === '\n') result += '\n';
        index += 1;
      }
      index += 2;
      continue;
    }
    result += char;
    index += 1;
  }
  return result;
}

function stripTrailingCommas(text: string): string {
  let result = '';
  let inString = false;
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (inString) {
      result += char;
      if (char === '\\' && index + 1 < text.length) {
        result += text[index + 1];
        index += 2;
        continue;
      }
      if (char === '"') inString = false;
      index += 1;
      continue;
    }
    if (char === '"') {
      inString = true;
      result += char;
      index += 1;
      continue;
    }
    if (char === ',') {
      let lookahead = index + 1;
      while (lookahead < text.length && /\s/.test(text[lookahead])) lookahead += 1;
      if (text[lookahead] === '}' || text[lookahead] === ']') {
        index += 1;
        continue;
      }
    }
    result += char;
    index += 1;
  }
  return result;
}
