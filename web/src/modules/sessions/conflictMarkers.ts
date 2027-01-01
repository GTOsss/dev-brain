export interface ParsedConflictBlock {
  id: string;
  index: number;
  start: number;
  end: number;
  startLine: number;
  endLine: number;
  ours: string;
  theirs: string;
  base?: string;
  raw: string;
}

/**
 * Разбирает стандартные маркеры merge-конфликта (`<<<<<<<`, `=======`,
 * `>>>>>>>`, опционально `|||||||` для diff3). Смещения — в символах строки
 * результата; блок включает строки маркеров целиком.
 */
export function parseConflictBlocks(text: string): ParsedConflictBlock[] {
  if (!text) return [];
  const lines: Array<{ raw: string; content: string; start: number; end: number }> = [];
  let offset = 0;
  const regex = /[^\n]*\n|[^\n]+$/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const raw = match[0];
    if (!raw) break;
    const withoutNewline = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
    const content = withoutNewline.endsWith('\r')
      ? withoutNewline.slice(0, -1)
      : withoutNewline;
    lines.push({ raw, content, start: offset, end: offset + raw.length });
    offset += raw.length;
    if (regex.lastIndex === text.length) break;
  }
  if (offset < text.length) {
    lines.push({
      raw: text.slice(offset),
      content: text.slice(offset),
      start: offset,
      end: text.length,
    });
  }

  const blocks: ParsedConflictBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!/^<{7}(?: |$)/.test(lines[i].content)) {
      i += 1;
      continue;
    }
    const start = lines[i].start;
    const startLine = i + 1;
    let mode: 'ours' | 'base' | 'theirs' = 'ours';
    let sawSeparator = false;
    let sawBase = false;
    const ours: string[] = [];
    const base: string[] = [];
    const theirs: string[] = [];
    let j = i + 1;
    let end = -1;
    let endLine = startLine;
    while (j < lines.length) {
      const content = lines[j].content;
      if (mode === 'ours' && /^\|{7}(?: |$)/.test(content)) {
        mode = 'base';
        sawBase = true;
        j += 1;
        continue;
      }
      if (mode !== 'theirs' && /^={7}(?: |$)/.test(content)) {
        mode = 'theirs';
        sawSeparator = true;
        j += 1;
        continue;
      }
      if (/^>{7}(?: |$)/.test(content)) {
        end = lines[j].end;
        endLine = j + 1;
        j += 1;
        break;
      }
      if (mode === 'ours') ours.push(lines[j].raw);
      else if (mode === 'base') base.push(lines[j].raw);
      else theirs.push(lines[j].raw);
      j += 1;
    }
    if (sawSeparator && end >= 0) {
      const index = blocks.length;
      blocks.push({
        id: `block-${index}`,
        index,
        start,
        end,
        startLine,
        endLine,
        ours: ours.join(''),
        theirs: theirs.join(''),
        ...(sawBase ? { base: base.join('') } : {}),
        raw: text.slice(start, end),
      });
      i = j;
    } else {
      i += 1;
    }
  }
  return blocks;
}

export function blockSignature(block: { ours: string; theirs: string; base?: string }): string {
  return `${block.ours}\u0000${block.theirs}\u0000${block.base ?? ''}`;
}
