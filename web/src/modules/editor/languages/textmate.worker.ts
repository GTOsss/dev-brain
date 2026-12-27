import {
  INITIAL,
  Registry,
  type IGrammar,
  type StateStack,
  type IRawGrammar,
} from 'vscode-textmate';
import { createOnigScanner, createOnigString, loadWASM } from 'vscode-oniguruma';
import { parseJsonc } from './parseJsonc';

interface GrammarDef {
  scopeName: string;
  path: string;
  packId: string;
  language?: string;
  injectTo?: string[];
}

interface DocState {
  scopeName: string;
  lines: string[];
  states: StateStack[];
  validLines: number;
}

const grammarDefs = new Map<string, GrammarDef>();
const grammarCache = new Map<string, Promise<IGrammar | null>>();
const docs = new Map<string, DocState>();
let registry: Registry | null = null;
let authToken = '';
let apiBase = '';
let initialized = false;
let initPromise: Promise<void> | null = null;

function assetUrl(packId: string, assetPath: string) {
  const encoded = assetPath
    .split('/')
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
    .join('/');
  return `${apiBase}/api/language-packs/${encodeURIComponent(packId)}/assets/${encoded}`;
}

async function fetchAsset(packId: string, assetPath: string): Promise<string> {
  const response = await fetch(assetUrl(packId, assetPath), {
    headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} для ${assetPath}`);
  return response.text();
}

async function setup(grammars: GrammarDef[], token: string, base: string) {
  authToken = token || '';
  apiBase = base || '';
  grammarDefs.clear();
  grammarCache.clear();
  docs.clear();
  registry = null;
  initialized = false;
  for (const grammar of grammars) grammarDefs.set(grammar.scopeName, grammar);

  const wasmResponse = await fetch('/onig.wasm');
  if (!wasmResponse.ok) throw new Error(`Не удалось загрузить onig.wasm (${wasmResponse.status})`);
  const wasm = await wasmResponse.arrayBuffer();
  await loadWASM(wasm);

  registry = new Registry({
    onigLib: Promise.resolve({
      createOnigScanner: (patterns: string[]) => createOnigScanner(patterns),
      createOnigString: (text: string) => createOnigString(text),
    }),
    loadGrammar: async (scopeName: string): Promise<IRawGrammar | null> => {
      const def = grammarDefs.get(scopeName);
      if (!def) return null;
      const raw = await fetchAsset(def.packId, def.path);
      return parseJsonc(raw) as IRawGrammar;
    },
    getInjections: (scopeName: string) => {
      const injections: string[] = [];
      for (const def of grammarDefs.values()) {
        if (def.injectTo?.includes(scopeName)) injections.push(def.scopeName);
      }
      return injections;
    },
  });
  initialized = true;
}

async function getGrammar(scopeName: string): Promise<IGrammar | null> {
  if (!registry) return null;
  const cached = grammarCache.get(scopeName);
  if (cached) return cached;
  const promise = registry.loadGrammar(scopeName).catch((error) => {
    console.warn('[textmate worker] не удалось загрузить грамматику', scopeName, error);
    return null;
  });
  grammarCache.set(scopeName, promise);
  return promise;
}

async function handleTokenize(message: {
  id: number;
  docId: string;
  languageId: string;
  scopeName: string;
  lines: string[];
  startLine: number;
  version: number;
}) {
  if (!initialized) {
    postMessage({
      type: 'tokens',
      id: message.id,
      docId: message.docId,
      version: message.version,
      startLine: 0,
      grammarAvailable: false,
      tokensByLine: [],
    });
    return;
  }
  const grammar = await getGrammar(message.scopeName);
  if (!grammar) {
    postMessage({
      type: 'tokens',
      id: message.id,
      docId: message.docId,
      version: message.version,
      startLine: 0,
      grammarAvailable: false,
      tokensByLine: [],
    });
    return;
  }
  const lines = message.lines;
  let doc = docs.get(message.docId);
  if (!doc || doc.scopeName !== message.scopeName) {
    doc = { scopeName: message.scopeName, lines: lines.slice(), states: [INITIAL], validLines: 0 };
    docs.set(message.docId, doc);
  }
  doc.lines = lines.slice();
  // Определяем с какой строки пересчитывать: не раньше, чем запросил клиент,
  // и не позже, чем уже валидно закэшировано.
  let start = Math.max(0, Math.min(message.startLine, lines.length));
  if (start <= doc.validLines && doc.states.length >= start + 1) {
    doc.states.length = start + 1;
    doc.validLines = start;
  } else if (doc.states.length > doc.validLines + 1) {
    doc.states.length = doc.validLines + 1;
    start = doc.validLines;
  } else {
    start = doc.validLines;
  }
  if (start > lines.length) {
    // Документ стал короче — пересчитываем с начала.
    start = 0;
    doc.states = [INITIAL];
    doc.validLines = 0;
  }

  const tokensByLine: Array<Array<{ startIndex: number; scopes: string }>> = [];
  let state = doc.states[start] ?? INITIAL;
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index];
    try {
      const result = grammar.tokenizeLine(line, state);
      state = result.ruleStack;
      tokensByLine.push(
        result.tokens.map((token) => ({
          startIndex: token.startIndex,
          scopes: token.scopes.join(' '),
        })),
      );
    } catch {
      tokensByLine.push([{ startIndex: 0, scopes: 'source' }]);
    }
    doc.states[index + 1] = state;
  }
  doc.validLines = lines.length;
  // Ограничиваем память: не держим состояния слишком большого числа документов.
  if (docs.size > 40) {
    const firstKey = docs.keys().next().value;
    if (firstKey && firstKey !== message.docId) docs.delete(firstKey);
  }
  postMessage({
    type: 'tokens',
    id: message.id,
    docId: message.docId,
    version: message.version,
    startLine: start,
    grammarAvailable: true,
    tokensByLine,
  });
}

let queue: Promise<void> = Promise.resolve();

self.onmessage = (event: MessageEvent) => {
  const message = event.data;
  if (!message || typeof message !== 'object') return;
  if (message.type === 'init') {
    queue = queue.then(async () => {
      try {
        await setup(message.grammars ?? [], message.token ?? '', message.apiBase ?? '');
        postMessage({ type: 'ready', id: message.id });
      } catch (error) {
        postMessage({ type: 'init-error', id: message.id, message: String(error) });
      }
    });
    return;
  }
  if (message.type === 'tokenize') {
    queue = queue.then(() =>
      handleTokenize(message).catch((error) => {
        postMessage({
          type: 'tokens',
          id: message.id,
          docId: message.docId,
          version: message.version,
          startLine: 0,
          grammarAvailable: false,
          tokensByLine: [],
        });
        postMessage({ type: 'error', message: String(error) });
      }),
    );
    return;
  }
  if (message.type === 'remove') {
    queue = queue.then(() => {
      docs.delete(message.docId);
    });
  }
};

export {};
