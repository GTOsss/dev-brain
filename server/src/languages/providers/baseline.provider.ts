import { readFile } from 'fs/promises';
import { Parser, Language, Query } from 'web-tree-sitter';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import type {
  DocumentSymbol,
  FoldingRange,
  Position,
  SelectionRange,
  ServerCapabilities,
  SymbolKind,
} from 'vscode-languageserver-protocol';
import type { TreeSitterDescriptor } from '@dev-brain/language-core';
import type { ProviderStatusValue } from './provider-status.service';
import type { LanguageProvider, ProviderContext } from './provider.types';

let parserInit: Promise<void> | null = null;

function ensureParserInit(): Promise<void> {
  if (!parserInit) {
    parserInit = Parser.init({
      locateFile: () => require.resolve('web-tree-sitter/web-tree-sitter.wasm'),
    });
  }
  return parserInit;
}

interface LanguageRuntime {
  language: Language;
  tagsQuery: Query | null;
  foldingQuery: Query | null;
}

interface ParsedDocument {
  version: number;
  tree: any;
  text: string;
}

function nodeRange(node: any) {
  return {
    start: { line: node.startPosition.row, character: node.startPosition.column },
    end: { line: node.endPosition.row, character: node.endPosition.column },
  };
}

function symbolKindForCapture(name: string): SymbolKind {
  if (name.includes('class')) return 5; // Class
  if (name.includes('interface')) return 11; // Interface
  if (name.includes('enum')) return 10; // Enum
  if (name.includes('type')) return 26; // TypeParameter
  if (name.includes('method')) return 6; // Method
  if (name.includes('function')) return 12; // Function
  if (name.includes('field') || name.includes('property')) return 7; // Property
  if (name.includes('variable')) return 13; // Variable
  return 12;
}

/**
 * Baseline-провайдер на web-tree-sitter: outline, folding, selectionRange
 * для языков без LSP (использует tree-sitter wasm и query-файлы из пака).
 */
export class BaselineLanguageProvider implements LanguageProvider {
  readonly kind = 'baseline' as const;
  readonly id: string;
  readonly packId: string;
  readonly providerKey: string;
  readonly languageIds: string[];
  status: ProviderStatusValue = 'stopped';
  statusMessage?: string;
  capabilities: ServerCapabilities = {
    documentSymbolProvider: true,
    foldingRangeProvider: true,
    selectionRangeProvider: true,
  };

  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private runtimes = new Map<string, LanguageRuntime>();
  private parsed = new Map<string, ParsedDocument>();
  private parser: Parser | null = null;

  constructor(
    private readonly ctx: ProviderContext,
    packId: string,
    private readonly descriptors: Map<string, TreeSitterDescriptor>,
  ) {
    this.id = 'baseline';
    this.packId = packId;
    this.providerKey = `${packId}:baseline`;
    this.languageIds = Array.from(descriptors.keys());
  }

  isInitialized() {
    return this.initialized;
  }

  private setStatus(status: ProviderStatusValue, message?: string) {
    this.status = status;
    this.statusMessage = message;
    this.ctx.setStatus(this.packId, this.id, status, message, this.languageIds);
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.doInitialize().finally(() => {
      this.initPromise = null;
    });
    return this.initPromise;
  }

  private async doInitialize(): Promise<void> {
    this.setStatus('starting');
    try {
      await ensureParserInit();
      this.parser = new Parser();
      // Прогреваем первую доступную грамматику, чтобы отловить ошибки загрузки.
      const first = this.languageIds[0];
      if (first) await this.getRuntime(first);
      this.initialized = true;
      this.setStatus('ready');
    } catch (error) {
      this.setStatus('error', `tree-sitter: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async getRuntime(languageId: string): Promise<LanguageRuntime | null> {
    const cached = this.runtimes.get(languageId);
    if (cached) return cached;
    const descriptor = this.descriptors.get(languageId);
    if (!descriptor) return null;
    const grammarPath = this.ctx.resolvePackFile(this.packId, descriptor.grammar);
    if (!grammarPath) {
      this.ctx.log('warn', `tree-sitter: не найден файл грамматики ${descriptor.grammar}`);
      return null;
    }
    try {
      const language = await Language.load(grammarPath);
      const loadQuery = async (assetPath?: string) => {
        if (!assetPath) return null;
        const file = this.ctx.resolvePackFile(this.packId, assetPath);
        if (!file) return null;
        try {
          const source = await readFile(file, 'utf8');
          return new Query(language, source);
        } catch (error) {
          this.ctx.log('warn', `tree-sitter query ${assetPath}: ${String(error)}`);
          return null;
        }
      };
      const runtime: LanguageRuntime = {
        language,
        tagsQuery: await loadQuery(descriptor.tags),
        foldingQuery: await loadQuery(descriptor.folding),
      };
      this.runtimes.set(languageId, runtime);
      return runtime;
    } catch (error) {
      this.ctx.log('warn', `tree-sitter: не удалось загрузить ${languageId}: ${String(error)}`);
      return null;
    }
  }

  private async getParsed(document: TextDocument): Promise<ParsedDocument | null> {
    if (!this.parser) return null;
    const cached = this.parsed.get(document.uri);
    if (cached && cached.version === document.version) return cached;
    const runtime = await this.getRuntime(document.languageId);
    if (!runtime) return null;
    try {
      this.parser.setLanguage(runtime.language);
      const text = document.getText();
      const tree = this.parser.parse(text);
      const entry = { version: document.version, tree, text };
      this.parsed.set(document.uri, entry);
      if (this.parsed.size > 64) {
        const oldest = this.parsed.keys().next().value;
        if (oldest) this.parsed.delete(oldest);
      }
      return entry;
    } catch (error) {
      this.ctx.log('warn', `tree-sitter parse ${document.uri}: ${String(error)}`);
      return null;
    }
  }

  didOpen() {
    // парсинг ленивый по запросу
  }

  didChange(event: { uri: string }) {
    this.parsed.delete(event.uri);
  }

  didClose(uri: string) {
    this.parsed.delete(uri);
  }

  didChangeWatchedFiles() {
    // открытые документы не зависят от диска
  }

  supports(method: string): boolean {
    return (
      method === 'textDocument/documentSymbol' ||
      method === 'textDocument/foldingRange' ||
      method === 'textDocument/selectionRange'
    );
  }

  async notify(): Promise<void> {
    // baseline не публикует push-диагностику
  }

  async request(method: string, params: any): Promise<any> {
    if (!this.initialized) return null;
    const uri = params?.textDocument?.uri;
    if (!uri) return null;
    const document = this.ctx.documents.get(uri);
    if (!document) return null;
    const parsed = await this.getParsed(document);
    if (!parsed) return null;
    const runtime = await this.getRuntime(document.languageId);
    if (!runtime) return null;
    const tree = parsed.tree;
    if (method === 'textDocument/documentSymbol') {
      return this.getDocumentSymbols(document, runtime, tree);
    }
    if (method === 'textDocument/foldingRange') {
      return this.getFoldingRanges(runtime, tree);
    }
    if (method === 'textDocument/selectionRange') {
      const positions: Position[] = Array.isArray(params.positions)
        ? params.positions
        : params.position
          ? [params.position]
          : [];
      return positions.map((position) => this.getSelectionRange(tree, position));
    }
    return null;
  }

  private getDocumentSymbols(document: TextDocument, runtime: LanguageRuntime, tree: any): DocumentSymbol[] {
    if (!runtime.tagsQuery) return [];
    let matches: any[] = [];
    try {
      matches = runtime.tagsQuery.matches(tree.rootNode);
    } catch {
      return [];
    }
    const symbols: DocumentSymbol[] = [];
    const seen = new Set<string>();
    for (const match of matches) {
      const captures: any[] = match.captures ?? [];
      const defCapture = captures.find((capture) => capture.name.startsWith('definition'));
      const nameCapture = captures.find((capture) => capture.name === 'name');
      if (!defCapture) continue;
      const nameNode = nameCapture?.node ?? defCapture.node;
      const name = nameNode.text?.trim();
      if (!name) continue;
      const range = nodeRange(defCapture.node);
      const selectionRange = nodeRange(nameNode);
      const key = `${name}:${range.start.line}:${range.start.character}`;
      if (seen.has(key)) continue;
      seen.add(key);
      symbols.push({
        name,
        detail: defCapture.name.replace(/^definition\.?/, '') || undefined,
        kind: symbolKindForCapture(defCapture.name),
        range,
        selectionRange,
        children: [],
      });
    }
    // Иерархия: вкладываем символы по диапазонам.
    const roots: DocumentSymbol[] = [];
    const stack: DocumentSymbol[] = [];
    symbols.sort((a, b) => {
      const lineDiff = a.range.start.line - b.range.start.line;
      if (lineDiff !== 0) return lineDiff;
      return b.range.end.line - a.range.end.line;
    });
    for (const symbol of symbols) {
      while (stack.length > 0 && !containsRange(stack[stack.length - 1].range, symbol.range)) {
        stack.pop();
      }
      if (stack.length > 0) {
        stack[stack.length - 1].children!.push(symbol);
      } else {
        roots.push(symbol);
      }
      stack.push(symbol);
    }
    void document;
    return roots;
  }

  private getFoldingRanges(runtime: LanguageRuntime, tree: any): FoldingRange[] {
    if (!runtime.foldingQuery) return [];
    let matches: any[] = [];
    try {
      matches = runtime.foldingQuery.matches(tree.rootNode);
    } catch {
      return [];
    }
    const seen = new Set<string>();
    const ranges: FoldingRange[] = [];
    for (const match of matches) {
      for (const capture of match.captures ?? []) {
        if (!capture.name.includes('fold')) continue;
        const node = capture.node;
        const startLine = node.startPosition.row;
        let endLine = node.endPosition.row;
        if (node.endPosition.column === 0 && endLine > startLine) endLine -= 1;
        if (endLine <= startLine) continue;
        const key = `${startLine}:${endLine}`;
        if (seen.has(key)) continue;
        seen.add(key);
        ranges.push({ startLine, endLine, kind: 'region' });
      }
    }
    return ranges;
  }

  private getSelectionRange(tree: any, position: Position): SelectionRange {
    const baseRange = { start: position, end: position };
    try {
      let node = tree.rootNode.descendantForPosition({
        row: position.line,
        column: position.character,
      });
      const chain: Array<{ start: Position; end: Position }> = [];
      let current = node;
      while (current) {
        chain.push(nodeRange(current));
        current = current.parent;
      }
      if (chain.length === 0) return { range: baseRange };
      const root: SelectionRange = { range: chain[0] };
      let outer = root;
      for (let index = 1; index < chain.length; index += 1) {
        const next = chain[index];
        const prev = chain[index - 1];
        if (
          next.start.line === prev.start.line &&
          next.start.character === prev.start.character &&
          next.end.line === prev.end.line &&
          next.end.character === prev.end.character
        ) {
          continue;
        }
        const parent: SelectionRange = { range: next };
        outer.parent = parent;
        outer = parent;
      }
      return root;
    } catch {
      return { range: baseRange };
    }
  }

  async shutdown(): Promise<void> {
    for (const runtime of this.runtimes.values()) {
      try {
        runtime.tagsQuery?.delete();
        runtime.foldingQuery?.delete();
      } catch {
        // игнорируем
      }
    }
    this.runtimes.clear();
    this.parsed.clear();
    try {
      this.parser?.delete();
    } catch {
      // игнорируем
    }
    this.parser = null;
    this.initialized = false;
    this.setStatus('stopped');
  }
}

function containsRange(outer: { start: Position; end: Position }, inner: { start: Position; end: Position }) {
  const startsBefore =
    outer.start.line < inner.start.line ||
    (outer.start.line === inner.start.line && outer.start.character <= inner.start.character);
  const endsAfter =
    outer.end.line > inner.end.line ||
    (outer.end.line === inner.end.line && outer.end.character >= inner.end.character);
  return startsBefore && endsAfter;
}
