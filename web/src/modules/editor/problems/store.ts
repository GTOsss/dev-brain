import { create } from 'zustand';
import type { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver-protocol';
import { URI } from 'vscode-uri';

export interface ProblemItem {
  uri: string;
  relativePath: string;
  message: string;
  severity: 'error' | 'warning' | 'info' | 'hint';
  code?: string | number | null;
  source?: string;
  line: number;
  character: number;
  endLine: number;
  endCharacter: number;
}

interface ProblemsState {
  byUri: Record<string, Diagnostic[]>;
  versionByUri: Record<string, number>;
  filters: Record<'error' | 'warning' | 'info' | 'hint', boolean>;
  panelOpen: boolean;
  setDiagnostics: (uri: string, diagnostics: Diagnostic[], version?: number) => void;
  clearUri: (uri: string) => void;
  clearAll: () => void;
  toggleFilter: (severity: 'error' | 'warning' | 'info' | 'hint') => void;
  setPanelOpen: (open: boolean) => void;
  togglePanel: () => void;
}

export function severityToString(severity: DiagnosticSeverity | undefined): ProblemItem['severity'] {
  switch (severity) {
    case 1:
      return 'error';
    case 2:
      return 'warning';
    case 3:
      return 'info';
    default:
      return 'hint';
  }
}

export function severityToMonaco(severity: DiagnosticSeverity | undefined): number {
  switch (severity) {
    case 1:
      return 8; // MarkerSeverity.Error
    case 2:
      return 4; // MarkerSeverity.Warning
    case 3:
      return 2; // MarkerSeverity.Info
    default:
      return 1; // MarkerSeverity.Hint
  }
}

export function diagnosticToProblem(uri: string, diagnostic: Diagnostic, projectPath?: string): ProblemItem {
  let relativePath = uri;
  try {
    const fsPath = URI.parse(uri).fsPath;
    if (projectPath) {
      const normalizedRoot = projectPath.replace(/\\/g, '/').replace(/\/$/, '');
      const normalizedPath = fsPath.replace(/\\/g, '/');
      if (normalizedPath.toLowerCase().startsWith(`${normalizedRoot.toLowerCase()}/`)) {
        relativePath = normalizedPath.slice(normalizedRoot.length + 1);
      } else {
        relativePath = fsPath;
      }
    } else {
      relativePath = fsPath;
    }
  } catch {
    relativePath = uri;
  }
  return {
    uri,
    relativePath,
    message: diagnostic.message,
    severity: severityToString(diagnostic.severity),
    code: typeof diagnostic.code === 'object' && diagnostic.code ? diagnostic.code.value : diagnostic.code ?? null,
    source: diagnostic.source,
    line: diagnostic.range.start.line,
    character: diagnostic.range.start.character,
    endLine: diagnostic.range.end.line,
    endCharacter: diagnostic.range.end.character,
  };
}

export const useProblemsStore = create<ProblemsState>((set, get) => ({
  byUri: {},
  versionByUri: {},
  filters: { error: true, warning: true, info: true, hint: true },
  panelOpen: false,

  setDiagnostics: (uri, diagnostics, version) => {
    set((state) => {
      const next = { ...state.byUri };
      if (!diagnostics || diagnostics.length === 0) delete next[uri];
      else next[uri] = diagnostics;
      return {
        byUri: next,
        versionByUri: version !== undefined ? { ...state.versionByUri, [uri]: version } : state.versionByUri,
      };
    });
  },

  clearUri: (uri) => {
    set((state) => {
      if (!(uri in state.byUri)) return state;
      const next = { ...state.byUri };
      delete next[uri];
      return { byUri: next };
    });
  },

  clearAll: () => set({ byUri: {}, versionByUri: {} }),

  toggleFilter: (severity) => {
    set((state) => ({
      filters: { ...state.filters, [severity]: !state.filters[severity] },
    }));
  },

  setPanelOpen: (open) => set({ panelOpen: open }),
  togglePanel: () => set({ panelOpen: !get().panelOpen }),
}));

export function getProblemItems(projectPath?: string): ProblemItem[] {
  const { byUri, filters } = useProblemsStore.getState();
  const items: ProblemItem[] = [];
  for (const [uri, diagnostics] of Object.entries(byUri)) {
    for (const diagnostic of diagnostics) {
      const item = diagnosticToProblem(uri, diagnostic, projectPath);
      if (!filters[item.severity]) continue;
      items.push(item);
    }
  }
  items.sort((a, b) => {
    const pathCompare = a.relativePath.localeCompare(b.relativePath);
    if (pathCompare !== 0) return pathCompare;
    if (a.line !== b.line) return a.line - b.line;
    return a.character - b.character;
  });
  return items;
}

export function countBySeverity(byUri: Record<string, Diagnostic[]>) {
  let errors = 0;
  let warnings = 0;
  for (const diagnostics of Object.values(byUri)) {
    for (const diagnostic of diagnostics) {
      if (diagnostic.severity === 1) errors += 1;
      else if (diagnostic.severity === 2) warnings += 1;
    }
  }
  return { errors, warnings };
}
