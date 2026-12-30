import type { TextDocument } from 'vscode-languageserver-textdocument';
import type {
  CancellationToken,
  Diagnostic,
  ServerCapabilities,
  WorkspaceEdit,
} from 'vscode-languageserver-protocol';
import type { ProjectSettings } from '@dev-brain/language-core';
import type { DocumentStore } from '../documents/document-store';
import type { ProviderStatusValue } from './provider-status.service';

export interface ProviderContext {
  projectId: string;
  projectPath: string;
  rootUri: string;
  documents: DocumentStore;
  settings: () => ProjectSettings;
  getSettings: () => Promise<ProjectSettings>;
  resolvePackFile: (packId: string, assetPath: string) => string | null;
  dataDir: string;
  listProjectFiles: (extensions: string[]) => Promise<string[]>;
  publishDiagnostics: (
    uri: string,
    diagnostics: Diagnostic[],
    version?: number,
    providerKey?: string,
  ) => void;
  setStatus: (
    packId: string,
    providerId: string,
    status: ProviderStatusValue,
    message?: string,
    languageIds?: string[],
  ) => void;
  applyWorkspaceEdit: (edit: WorkspaceEdit) => Promise<{ applied: boolean; failureReason?: string }>;
  showDocument?: (params: any) => Promise<{ success: boolean }>;
  notifyClient: (method: string, params: any) => void;
  log: (level: 'error' | 'warn' | 'info' | 'debug' | 'trace', message: string, data?: unknown) => void;
}

export interface LanguageProvider {
  readonly id: string;
  readonly packId: string;
  readonly providerKey: string;
  readonly kind: 'external' | 'builtin' | 'baseline' | 'docs';
  readonly languageIds: string[];
  status: ProviderStatusValue;
  statusMessage?: string;
  capabilities: ServerCapabilities;
  initialize(): Promise<void>;
  isInitialized(): boolean;
  supports(method: string): boolean;
  request(method: string, params: any, token?: CancellationToken): Promise<any>;
  notify(method: string, params: any): Promise<void>;
  didOpen?(document: TextDocument): void;
  didChange?(event: {
    uri: string;
    version: number;
    changes: import('vscode-languageserver-protocol').TextDocumentContentChangeEvent[];
  }): void;
  didClose?(uri: string): void;
  didChangeWatchedFiles?(changes: Array<{ uri: string; type: number }>): void;
  didChangeConfiguration?(settings: ProjectSettings): void;
  shutdown(): Promise<void>;
}

export function capabilityFlagSupports(capabilities: Record<string, boolean>, method: string): boolean {
  const map: Record<string, string> = {
    'textDocument/completion': 'completion',
    'completionItem/resolve': 'completion',
    'textDocument/hover': 'hover',
    'textDocument/signatureHelp': 'signatureHelp',
    'textDocument/definition': 'definition',
    'textDocument/declaration': 'definition',
    'textDocument/typeDefinition': 'definition',
    'textDocument/implementation': 'definition',
    'textDocument/references': 'references',
    'textDocument/prepareRename': 'rename',
    'textDocument/rename': 'rename',
    'textDocument/codeAction': 'codeActions',
    'codeAction/resolve': 'codeActions',
    'textDocument/formatting': 'formatting',
    'textDocument/rangeFormatting': 'formatting',
    'textDocument/onTypeFormatting': 'formatting',
    'textDocument/semanticTokens/full': 'semanticTokens',
    'textDocument/semanticTokens/range': 'semanticTokens',
    'textDocument/inlayHint': 'inlayHints',
    'inlayHint/resolve': 'inlayHints',
    'textDocument/foldingRange': 'folding',
    'textDocument/documentSymbol': 'symbols',
    'workspace/symbol': 'workspaceSymbols',
    'textDocument/documentLink': 'documentLinks',
    'documentLink/resolve': 'documentLinks',
    'textDocument/codeLens': 'codeLens',
    'codeLens/resolve': 'codeLens',
    'textDocument/selectionRange': 'selectionRange',
    'textDocument/linkedEditingRange': 'linkedEditing',
    'textDocument/prepareCallHierarchy': 'callHierarchy',
    'callHierarchy/incomingCalls': 'callHierarchy',
    'callHierarchy/outgoingCalls': 'callHierarchy',
    'textDocument/prepareTypeHierarchy': 'typeHierarchy',
    'typeHierarchy/supertypes': 'typeHierarchy',
    'typeHierarchy/subtypes': 'typeHierarchy',
  };
  const key = map[method];
  if (!key) return false;
  return Boolean(capabilities[key]);
}

export function extractDocumentUri(params: any): string | null {
  if (!params || typeof params !== 'object') return null;
  if (typeof params.textDocument?.uri === 'string') return params.textDocument.uri;
  if (typeof params.uri === 'string') return params.uri;
  if (typeof params.document?.uri === 'string') return params.document.uri;
  return null;
}
