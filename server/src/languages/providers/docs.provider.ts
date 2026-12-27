import { promises as fs } from 'fs';
import * as path from 'path';
import { URI } from 'vscode-uri';
import type { Hover, MarkupContent } from 'vscode-languageserver-protocol';
import type { ProviderContext } from './provider.types';

interface DocEntry {
  title: string;
  normalized: string;
  uri: string;
  line: number;
}

/**
 * Docs-провайдер: индексирует markdown-документацию проекта (README.md, docs/**)
 * и подмешивает ссылки на неё в hover и completion.
 */
export class DocsIndex {
  private entries: DocEntry[] = [];
  private loaded = false;
  private loading: Promise<void> | null = null;

  constructor(private readonly ctx: ProviderContext) {}

  invalidate() {
    this.loaded = false;
    this.entries = [];
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (this.loading) return this.loading;
    this.loading = this.loadInternal().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private normalize(title: string) {
    return title
      .trim()
      .toLowerCase()
      .replace(/[`*_~]/g, '')
      .replace(/[^\p{L}\p{N}_\s.-]+/gu, '')
      .replace(/\s+/g, ' ');
  }

  private async loadInternal() {
    const entries: DocEntry[] = [];
    try {
      const files = await this.ctx.listProjectFiles(['.md', '.markdown']);
      const relevant = files
        .filter((file) => {
          const relative = path.relative(this.ctx.projectPath, file).split(path.sep).join('/').toLowerCase();
          return (
            relative === 'readme.md' ||
            relative.startsWith('docs/') ||
            relative.includes('/docs/') ||
            relative.endsWith('.md') && relative.split('/').length <= 3
          );
        })
        .slice(0, 120);
      for (const file of relevant) {
        let text: string;
        try {
          const stat = await fs.stat(file);
          if (stat.size > 512 * 1024) continue;
          text = await fs.readFile(file, 'utf8');
        } catch {
          continue;
        }
        const uri = URI.file(file).toString();
        const lines = text.split(/\r?\n/);
        for (let index = 0; index < lines.length; index += 1) {
          const match = /^(#{1,4})\s+(.+?)\s*#*\s*$/.exec(lines[index]);
          if (!match) continue;
          const title = match[2].replace(/`/g, '').trim();
          if (!title) continue;
          entries.push({
            title,
            normalized: this.normalize(title),
            uri,
            line: index + 1,
          });
          if (entries.length > 3000) break;
        }
        if (entries.length > 3000) break;
      }
    } catch {
      // индексация документации не должна ломать hover/completion
    }
    this.entries = entries;
    this.loaded = true;
  }

  async findMatches(symbol: string, limit = 3): Promise<DocEntry[]> {
    await this.ensureLoaded();
    const needle = this.normalize(symbol);
    if (!needle || needle.length < 2) return [];
    const exact: DocEntry[] = [];
    const partial: DocEntry[] = [];
    for (const entry of this.entries) {
      if (entry.normalized === needle) exact.push(entry);
      else if (needle.length >= 4 && (entry.normalized.includes(needle) || needle.includes(entry.normalized))) {
        partial.push(entry);
      }
      if (exact.length >= limit) break;
    }
    return [...exact, ...partial].slice(0, limit);
  }

  async augmentHover(symbol: string, hover: Hover | null | undefined): Promise<Hover | null | undefined> {
    const matches = await this.findMatches(symbol);
    if (matches.length === 0) return hover;
    const linkBlock =
      '\n\n---\n**Документация проекта:**\n' +
      matches.map((entry) => `- [${entry.title}](${entry.uri}#L${entry.line})`).join('\n');
    const appendMarkdown = (value: string) => `${value}${linkBlock}`;
    if (!hover) {
      return {
        contents: { kind: 'markdown', value: `**${symbol}**${linkBlock}` } as MarkupContent,
      };
    }
    const contents = (hover as any).contents;
    if (typeof contents === 'string') {
      return { ...hover, contents: appendMarkdown(contents) };
    }
    if (Array.isArray(contents)) {
      return {
        ...hover,
        contents: [...contents, { language: 'markdown', value: linkBlock }],
      };
    }
    if (contents && typeof contents === 'object' && typeof (contents as any).value === 'string') {
      return {
        ...hover,
        contents: {
          ...contents,
          kind: (contents as any).kind ?? 'markdown',
          value: appendMarkdown((contents as any).value),
        },
      };
    }
    return hover;
  }

  async augmentCompletion(result: any): Promise<any> {
    if (!result) return result;
    const items: any[] = Array.isArray(result) ? result : Array.isArray(result.items) ? result.items : [];
    if (items.length === 0) return result;
    await this.ensureLoaded();
    if (this.entries.length === 0) return result;
    // Индексируем документацию по нормализованному заголовку.
    const index = new Map<string, DocEntry>();
    for (const entry of this.entries) {
      if (!index.has(entry.normalized)) index.set(entry.normalized, entry);
    }
    for (const item of items.slice(0, 200)) {
      if (!item || typeof item.label !== 'string') continue;
      if (item.documentation) continue;
      const entry = index.get(this.normalize(item.label));
      if (!entry) continue;
      item.documentation = {
        kind: 'markdown',
        value: `[${entry.title}](${entry.uri}#L${entry.line})`,
      };
    }
    return result;
  }
}
