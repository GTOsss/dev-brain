import type * as Monaco from 'monaco-editor';
import { monaco } from '../monaco/setup';
import type { GitChangeBlock } from './gitChanges';

const MAX_PREVIEW_LINES = 20;
const MAX_PREVIEW_LINE_LENGTH = 160;

const CHANGE_COLORS = {
  added: '#62b55f',
  modified: '#6ca4e8',
  deleted: '#e06c75',
} as const;

function formatPreviewLines(lines: string[]): string {
  const visible = lines.slice(0, MAX_PREVIEW_LINES).map((line) =>
    line.length > MAX_PREVIEW_LINE_LENGTH
      ? `${line.slice(0, MAX_PREVIEW_LINE_LENGTH)}…`
      : line,
  );
  const escaped = visible
    .join('\n')
    .replace(/~~~/g, '~ ~~');
  const suffix =
    lines.length > MAX_PREVIEW_LINES
      ? `\n… ещё ${lines.length - MAX_PREVIEW_LINES} строк`
      : '';
  return `~~~\n${escaped}\n~~~${suffix}`;
}

function buildHoverMessage(block: GitChangeBlock): Monaco.IMarkdownString {
  const parts: string[] = [];
  if (block.type === 'added') {
    parts.push(`**Git: добавлено строк — ${block.newLines.length}**`);
  } else if (block.type === 'modified') {
    parts.push(
      `**Git: изменено строк — −${block.originalLines.length} +${block.newLines.length}**`,
    );
  } else {
    parts.push(`**Git: удалено строк — ${block.originalLines.length}**`);
  }
  if (block.originalLines.length > 0) {
    parts.push(`Исходная версия (HEAD):\n\n${formatPreviewLines(block.originalLines)}`);
  }
  if (block.newLines.length > 0) {
    parts.push(`Текущая версия:\n\n${formatPreviewLines(block.newLines)}`);
  }
  return { value: parts.join('\n\n') };
}

export function buildGitDecorations(
  model: Monaco.editor.ITextModel,
  blocks: GitChangeBlock[],
): Monaco.editor.IModelDeltaDecoration[] {
  const lineCount = Math.max(1, model.getLineCount());
  const clampLine = (line: number) => Math.min(lineCount, Math.max(1, line));
  const decorations: Monaco.editor.IModelDeltaDecoration[] = [];

  for (const block of blocks) {
    const hoverMessage = buildHoverMessage(block);

    if (block.type === 'deleted') {
      const line = clampLine(block.startLine);
      const endColumn = Math.max(1, model.getLineMaxColumn(line));
      decorations.push({
        range: {
          startLineNumber: line,
          startColumn: 1,
          endLineNumber: line,
          endColumn,
        },
        options: {
          glyphMarginClassName: 'git-diff-deleted-gutter',
          glyphMarginHoverMessage: hoverMessage,
          hoverMessage,
          overviewRuler: {
            color: CHANGE_COLORS.deleted,
            position: monaco.editor.OverviewRulerLane.Left,
          },
        },
      });
      continue;
    }

    const start = clampLine(block.startLine);
    const end = clampLine(block.endLine);
    const backgroundClass =
      block.type === 'added' ? 'git-diff-added-line' : 'git-diff-modified-line';
    const gutterClass =
      block.type === 'added' ? 'git-diff-added-gutter' : 'git-diff-modified-gutter';
    const color = CHANGE_COLORS[block.type];

    for (let line = start; line <= end; line += 1) {
      decorations.push({
        range: {
          startLineNumber: line,
          startColumn: 1,
          endLineNumber: line,
          endColumn: 1,
        },
        options: {
          isWholeLine: true,
          className: backgroundClass,
          glyphMarginClassName: gutterClass,
          glyphMarginHoverMessage: hoverMessage,
          hoverMessage,
          ...(line === start
            ? {
                overviewRuler: {
                  color,
                  position: monaco.editor.OverviewRulerLane.Left,
                },
              }
            : {}),
        },
      });
    }
  }

  return decorations;
}
