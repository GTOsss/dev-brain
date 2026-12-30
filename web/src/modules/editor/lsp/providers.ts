import { monaco } from '../monaco/setup';
import type * as Monaco from 'monaco-editor';
import { SEMANTIC_TOKEN_MODIFIERS, SEMANTIC_TOKEN_TYPES } from '@dev-brain/language-core';
import type { LanguageDto, LanguageRegistrySnapshot } from '@dev-brain/language-core';
import { getActiveLspClient } from './context';
import { applyWorkspaceEditClient, executeLspCommand } from './applyEdit';
import { useEditorStore } from '../store';

/* ---------------------------------- helpers ---------------------------------- */

type Emitter = {
  event: (listener: (...args: any[]) => any) => { dispose(): void };
  fire: () => void;
};

function createEmitter(): Emitter {
  const listeners = new Set<() => void>();
  return {
    event(listener) {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    fire() {
      for (const listener of Array.from(listeners)) {
        try {
          listener();
        } catch {
          // игнорируем ошибки слушателей
        }
      }
    },
  };
}

const semanticTokensEmitters = new Map<string, Emitter>();
const inlayHintEmitters = new Map<string, Emitter>();
const codeLensEmitters = new Map<string, Emitter>();

function emitterFor(map: Map<string, Emitter>, languageId: string) {
  let emitter = map.get(languageId);
  if (!emitter) {
    emitter = createEmitter();
    map.set(languageId, emitter);
  }
  return emitter;
}

export function fireSemanticTokensChanged(languageId?: string) {
  if (languageId) {
    semanticTokensEmitters.get(languageId)?.fire();
    return;
  }
  for (const emitter of semanticTokensEmitters.values()) emitter.fire();
}

export function fireInlayHintsChanged(languageId?: string) {
  if (languageId) {
    inlayHintEmitters.get(languageId)?.fire();
    return;
  }
  for (const emitter of inlayHintEmitters.values()) emitter.fire();
}

export function fireCodeLensChanged(languageId?: string) {
  if (languageId) {
    codeLensEmitters.get(languageId)?.fire();
    return;
  }
  for (const emitter of codeLensEmitters.values()) emitter.fire();
}

function toLspPosition(position: Monaco.Position | Monaco.IPosition) {
  if ('lineNumber' in position) {
    return { line: position.lineNumber - 1, character: position.column - 1 };
  }
  return { line: position.line, character: position.character };
}

function toLspRange(range: Monaco.IRange) {
  return {
    start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
    end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
  };
}

function toMonacoRange(range: { start: { line: number; character: number }; end: { line: number; character: number } }): Monaco.IRange {
  return new monaco.Range(
    range.start.line + 1,
    range.start.character + 1,
    range.end.line + 1,
    range.end.character + 1,
  );
}

function toMonacoRangeLike(range: { start: { line: number; character: number }; end: { line: number; character: number } }) {
  return {
    startLineNumber: range.start.line + 1,
    startColumn: range.start.character + 1,
    endLineNumber: range.end.line + 1,
    endColumn: range.end.character + 1,
  };
}

function toMonacoPosition(position: { line: number; character: number }) {
  return { lineNumber: position.line + 1, column: position.character + 1 };
}

function toLspTextEdits(edits: any[], model: Monaco.editor.ITextModel): Monaco.languages.TextEdit[] {
  if (!Array.isArray(edits)) return [];
  return edits
    .filter((edit) => edit && edit.range && typeof edit.newText === 'string')
    .map((edit) => ({ range: toMonacoRange(edit.range), text: edit.newText }))
    .filter((edit) => edit.range.endLineNumber <= model.getLineCount());
}

function markdownFromLsp(value: any): Monaco.IMarkdownString | string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return { value };
  if (Array.isArray(value)) return { value: value.map((part) => markdownValue(part)).join('\n\n') };
  if (typeof value === 'object') {
    if (typeof value.value === 'string') {
      return { value: value.value };
    }
    if (typeof value.language === 'string') {
      return { value: `\`\`\`${value.language}\n${value.value ?? ''}\n\`\`\`` };
    }
  }
  return undefined;
}

function markdownValue(value: any): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(markdownValue).join('\n\n');
  if (value && typeof value === 'object') {
    if (typeof value.value === 'string') {
      if (typeof value.language === 'string' && value.language) {
        return `\`\`\`${value.language}\n${value.value}\n\`\`\``;
      }
      return value.value;
    }
  }
  return '';
}

function hoverContentsFromLsp(contents: any): Monaco.IMarkdownString[] {
  if (!contents) return [];
  const list = Array.isArray(contents) ? contents : [contents];
  const result: Monaco.IMarkdownString[] = [];
  for (const item of list) {
    const value = markdownValue(item);
    if (value) result.push({ value, isTrusted: false });
  }
  return result;
}

const LSP_TO_MONACO_COMPLETION_KIND = [
  18, 0, 1, 2, 3, 4, 5, 7, 8, 9, 12, 13, 15, 17, 27, 19, 20, 21, 23, 16, 14, 6, 10, 11, 24,
];

function mapCompletionKind(kind: number | undefined): Monaco.languages.CompletionItemKind {
  if (!kind || kind < 1) return monaco.languages.CompletionItemKind.Text;
  return (LSP_TO_MONACO_COMPLETION_KIND[kind - 1] ?? 18) as Monaco.languages.CompletionItemKind;
}

const lspCommandRegistry = new Map<string, { command: string; args: any[] }>();
let lspCommandSeq = 0;

function toMonacoCommand(command: any, model: Monaco.editor.ITextModel, position: Monaco.Position): Monaco.languages.Command | undefined {
  if (!command || typeof command !== 'object' || typeof command.command !== 'string') return undefined;
  let entry = Array.from(lspCommandRegistry.entries()).find(
    ([, value]) =>
      value.command === command.command &&
      JSON.stringify(value.args) === JSON.stringify(command.arguments ?? []),
  );
  let id: string;
  if (!entry) {
    const generated = `dev-brain.lsp.command.${++lspCommandSeq}`;
    lspCommandRegistry.set(generated, { command: command.command, args: command.arguments ?? [] });
    try {
      monaco.editor.registerCommand(generated, () => {
        const stored = lspCommandRegistry.get(generated);
        if (stored) void executeLspCommand(stored.command, stored.args);
      });
    } catch {
      // команда уже зарегистрирована
    }
    entry = [generated, { command: command.command, args: command.arguments ?? [] }];
  }
  id = entry[0];
  void model;
  void position;
  return { id, title: command.title ?? command.command, arguments: [] };
}

function convertCompletionItem(
  item: any,
  model: Monaco.editor.ITextModel,
  position: Monaco.Position,
): Monaco.languages.CompletionItem {
  const label =
    item.labelDetails && (item.labelDetails.detail || item.labelDetails.description)
      ? { label: String(item.label), detail: item.labelDetails.detail, description: item.labelDetails.description }
      : String(item.label);
  const text = item.textEdit?.newText ?? item.insertText ?? (typeof item.label === 'string' ? item.label : item.label?.label ?? '');
  const word = model.getWordUntilPosition(position);
  const defaultRange = new monaco.Range(
    position.lineNumber,
    word.startColumn,
    position.lineNumber,
    word.endColumn,
  );
  let range: Monaco.IRange | Monaco.languages.CompletionItemRanges = defaultRange;
  if (item.textEdit?.range) {
    range = toMonacoRange(item.textEdit.range);
  } else if (item.textEdit?.insert && item.textEdit?.replace) {
    range = {
      insert: toMonacoRange(item.textEdit.insert),
      replace: toMonacoRange(item.textEdit.replace),
    };
  } else if (item.textEdit?.insert && !item.textEdit?.replace) {
    range = toMonacoRange(item.textEdit.insert);
  }
  const monacoItem: any = {
    label,
    kind: mapCompletionKind(item.kind),
    detail: item.detail,
    documentation: markdownFromLsp(item.documentation),
    insertText: text,
    insertTextRules:
      item.insertTextFormat === 2
        ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
        : monaco.languages.CompletionItemInsertTextRule.None,
    range,
    filterText: item.filterText,
    sortText: item.sortText,
    preselect: item.preselect,
    commitCharacters: item.commitCharacters,
    additionalTextEdits: toLspTextEdits(item.additionalTextEdits ?? [], model),
    tags: Array.isArray(item.tags) ? item.tags.map((tag: number) => (tag === 1 ? 1 : tag)) : undefined,
    _lspItem: item,
  };
  if (item.command) {
    monacoItem.command = toMonacoCommand(item.command, model, position);
  }
  return monacoItem as Monaco.languages.CompletionItem;
}

function convertLocation(location: any): Monaco.languages.Location | Monaco.languages.LocationLink | null {
  if (!location) return null;
  if (location.targetUri) {
    return {
      uri: monaco.Uri.parse(location.targetUri),
      range: toMonacoRange(location.targetRange),
      targetSelectionRange: location.targetSelectionRange ? toMonacoRange(location.targetSelectionRange) : undefined,
      originSelectionRange: location.originSelectionRange ? toMonacoRange(location.originSelectionRange) : undefined,
    } as Monaco.languages.LocationLink;
  }
  if (location.uri && location.range) {
    return {
      uri: monaco.Uri.parse(location.uri),
      range: toMonacoRange(location.range),
    } as Monaco.languages.Location;
  }
  return null;
}

function convertLocations(result: any): Array<Monaco.languages.Location | Monaco.languages.LocationLink> {
  if (!result) return [];
  const list = Array.isArray(result) ? result : [result];
  return list.map(convertLocation).filter(Boolean) as Array<Monaco.languages.Location | Monaco.languages.LocationLink>;
}

function convertDiagnosticsFromMarkers(markers: Monaco.editor.IMarkerData[]): any[] {
  return markers.map((marker) => ({
    range: {
      start: { line: marker.startLineNumber - 1, character: marker.startColumn - 1 },
      end: { line: marker.endLineNumber - 1, character: marker.endColumn - 1 },
    },
    severity:
      marker.severity === 8 ? 1 : marker.severity === 4 ? 2 : marker.severity === 2 ? 3 : 4,
    code: marker.code,
    source: marker.source,
    message: marker.message,
  }));
}

const EXECUTE_CODE_ACTION_COMMAND = 'dev-brain.lsp.executeCodeAction';
const registeredCodeActions = new Map<string, any>();
let codeActionSeq = 0;

async function executeCodeActionEntry(id: string) {
  const raw = registeredCodeActions.get(id);
  if (!raw) return;
  let action = raw;
  const client = getActiveLspClient();
  if (!client) return;
  if (action.data !== undefined && !action.command) {
    const resolved = await client.request('codeAction/resolve', action);
    if (resolved) action = { ...action, ...resolved };
  }
  if (action.edit) {
    const result = await applyWorkspaceEditClient(action.edit);
    if (!result.applied) {
      console.warn('[lsp] Не удалось применить правку code action:', result.failureReason);
      return;
    }
  }
  if (action.command) {
    await executeLspCommand(action.command.command, action.command.arguments ?? []);
  }
}

function toMonacoCodeAction(action: any): Monaco.languages.CodeAction | null {
  if (!action) return null;
  const title = action.title ?? action.command?.title ?? 'Действие';
  if (action.kind === 'command' || (!action.edit && action.command && !action.disabled)) {
    // Простая команда — оборачиваем в наш обработчик.
    const lspAction = action.kind === 'command' ? { title, command: action.command } : action;
    const id = `dev-brain.lsp.codeAction.${++codeActionSeq}`;
    registeredCodeActions.set(id, lspAction);
    return {
      title,
      kind: lspAction.kind,
      isPreferred: lspAction.isPreferred,
      command: {
        id: EXECUTE_CODE_ACTION_COMMAND,
        title,
        arguments: [id],
      },
    } as Monaco.languages.CodeAction;
  }
  const id = `dev-brain.lsp.codeAction.${++codeActionSeq}`;
  registeredCodeActions.set(id, action);
  return {
    title,
    kind: action.kind,
    isPreferred: action.isPreferred,
    disabled: action.disabled ? action.disabled.reason ?? 'Действие недоступно' : undefined,
    command: {
      id: EXECUTE_CODE_ACTION_COMMAND,
      title,
      arguments: [id],
    },
  } as Monaco.languages.CodeAction;
}

/* ------------------------------ registration cache ------------------------------ */

const registered = new Map<string, Set<string>>();

function hasFeature(languageId: string, feature: string) {
  return registered.get(languageId)?.has(feature) ?? false;
}

function markFeature(languageId: string, feature: string) {
  let set = registered.get(languageId);
  if (!set) {
    set = new Set();
    registered.set(languageId, set);
  }
  set.add(feature);
}

let codeActionCommandRegistered = false;
function ensureGlobalCommands() {
  if (codeActionCommandRegistered) return;
  codeActionCommandRegistered = true;
  try {
    monaco.editor.registerCommand(EXECUTE_CODE_ACTION_COMMAND, (_accessor, id: string) => {
      void executeCodeActionEntry(id);
    });
  } catch {
    // команда уже зарегистрирована
  }
}

/* ---------------------------------- providers ---------------------------------- */

function registerCompletion(languageId: string) {
  const provider: Monaco.languages.CompletionItemProvider = {
    triggerCharacters: ['.', '/', '"', "'", '`', '<', '@', '#', '$', ' ', ':', ',', '(', '['],
    async provideCompletionItems(model, position, context, token) {
      const client = getActiveLspClient();
      if (!client) return { suggestions: [] };
      const result = await client.request(
        'textDocument/completion',
        {
          textDocument: { uri: model.uri.toString() },
          position: toLspPosition(position),
          context: {
            triggerKind: context.triggerKind + 1,
            triggerCharacter: context.triggerCharacter,
          },
        },
        token,
      );
      if (!result) return { suggestions: [] };
      const items = Array.isArray(result) ? result : result.items ?? [];
      return {
        suggestions: items.map((item: any) => {
          const converted = convertCompletionItem(item, model, position);
          (converted as any)._modelUri = model.uri.toString();
          return converted;
        }),
        incomplete: Array.isArray(result) ? false : Boolean(result.isIncomplete),
      };
    },
    async resolveCompletionItem(item, token) {
      const client = getActiveLspClient();
      const raw = (item as any)._lspItem;
      if (!client || !raw) return item;
      const resolved = await client.request('completionItem/resolve', raw, token);
      if (!resolved) return item;
      const modelUri = (item as any)._modelUri as string | undefined;
      const model =
        (modelUri ? monaco.editor.getModel(monaco.Uri.parse(modelUri)) : null) ?? undefined;
      const position =
        item.range && 'startLineNumber' in item.range
          ? new monaco.Position(item.range.startLineNumber, item.range.startColumn)
          : new monaco.Position(1, 1);
      const converted = convertCompletionItem(
        resolved,
        model ?? ({ getWordUntilPosition: () => ({ startColumn: 1, endColumn: 1 }) } as any),
        position,
      );
      const originalRange = (item as any).range;
      const originalInsertText = item.insertText;
      const merged: any = { ...item, ...converted };
      // Сохраняем исходные range/insertText, если resolve их не переопределил.
      if (!resolved.textEdit && originalRange) merged.range = originalRange;
      if (resolved.insertText === undefined && !resolved.textEdit) merged.insertText = originalInsertText;
      merged._modelUri = modelUri;
      return merged;
    },
  };
  monaco.languages.registerCompletionItemProvider(languageId, provider);
}

function registerHover(languageId: string) {
  monaco.languages.registerHoverProvider(languageId, {
    async provideHover(model, position, token) {
      const client = getActiveLspClient();
      if (!client) return null;
      const result = await client.request(
        'textDocument/hover',
        { textDocument: { uri: model.uri.toString() }, position: toLspPosition(position) },
        token,
      );
      if (!result) return null;
      const contents = hoverContentsFromLsp(result.contents);
      if (contents.length === 0) return null;
      return {
        contents,
        range: result.range ? toMonacoRange(result.range) : undefined,
      };
    },
  });
}

function registerSignatureHelp(languageId: string) {
  monaco.languages.registerSignatureHelpProvider(languageId, {
    signatureHelpTriggerCharacters: ['(', ',', '<'],
    signatureHelpRetriggerCharacters: [')'],
    async provideSignatureHelp(model, position, token, context) {
      const client = getActiveLspClient();
      if (!client) return null;
      const result = await client.request(
        'textDocument/signatureHelp',
        {
          textDocument: { uri: model.uri.toString() },
          position: toLspPosition(position),
          context: {
            triggerKind: context.triggerKind,
            triggerCharacter: context.triggerCharacter,
            isRetrigger: context.isRetrigger,
            activeSignatureHelp: context.activeSignatureHelp
              ? {
                  signatures: context.activeSignatureHelp.signatures.map((signature) => ({
                    label: signature.label,
                    parameters: (signature.parameters ?? []).map((parameter) => ({
                      label: parameter.label,
                    })),
                  })),
                  activeSignature: context.activeSignatureHelp.activeSignature,
                  activeParameter: context.activeSignatureHelp.activeParameter,
                }
              : undefined,
          },
        },
        token,
      );
      if (!result || !Array.isArray(result.signatures) || result.signatures.length === 0) return null;
      const signatures = result.signatures.map((signature: any) => ({
        label: String(signature.label ?? ''),
        documentation: markdownFromLsp(signature.documentation),
        parameters: (signature.parameters ?? []).map((parameter: any) => ({
          label: parameter.label,
          documentation: markdownFromLsp(parameter.documentation),
        })),
      }));
      const value: Monaco.languages.SignatureHelp = {
        signatures,
        activeSignature: result.activeSignature ?? 0,
        activeParameter: result.activeParameter ?? 0,
      };
      return { value, dispose: () => undefined };
    },
  });
}

function registerNavigation(_feature: 'definition', languageId: string) {
  const handler = async (model: Monaco.editor.ITextModel, position: Monaco.Position, token: Monaco.CancellationToken, method: string) => {
    const client = getActiveLspClient();
    if (!client) return null;
    const result = await client.request(
      method,
      { textDocument: { uri: model.uri.toString() }, position: toLspPosition(position) },
      token,
    );
    const converted = convertLocations(result);
    return converted.length > 0 ? (converted as any) : null;
  };
  monaco.languages.registerDefinitionProvider(languageId, {
    provideDefinition: (model, position, token) =>
      handler(model, position, token, 'textDocument/definition'),
  });
  monaco.languages.registerDeclarationProvider(languageId, {
    provideDeclaration: (model, position, token) =>
      handler(model, position, token, 'textDocument/declaration'),
  });
  monaco.languages.registerTypeDefinitionProvider(languageId, {
    provideTypeDefinition: (model, position, token) =>
      handler(model, position, token, 'textDocument/typeDefinition'),
  });
  monaco.languages.registerImplementationProvider(languageId, {
    provideImplementation: (model, position, token) =>
      handler(model, position, token, 'textDocument/implementation'),
  });
}

function registerReferences(languageId: string) {
  monaco.languages.registerReferenceProvider(languageId, {
    async provideReferences(model, position, context, token) {
      const client = getActiveLspClient();
      if (!client) return null;
      const result = await client.request(
        'textDocument/references',
        {
          textDocument: { uri: model.uri.toString() },
          position: toLspPosition(position),
          context: { includeDeclaration: context.includeDeclaration },
        },
        token,
      );
      const locations = convertLocations(result);
      return locations.length > 0 ? (locations as Monaco.languages.Location[]) : null;
    },
  });
}

function registerDocumentHighlight(languageId: string) {
  monaco.languages.registerDocumentHighlightProvider(languageId, {
    async provideDocumentHighlights(model, position, token) {
      const client = getActiveLspClient();
      if (!client) return null;
      const result = await client.request(
        'textDocument/documentHighlight',
        { textDocument: { uri: model.uri.toString() }, position: toLspPosition(position) },
        token,
      );
      if (!Array.isArray(result)) return null;
      return result.map((highlight: any) => ({
        range: toMonacoRange(highlight.range),
        kind: Math.max(0, (highlight.kind ?? 1) - 1),
      }));
    },
  });
}

function registerRename(languageId: string) {
  monaco.languages.registerRenameProvider(languageId, {
    async resolveRenameLocation(model, position, token) {
      const client = getActiveLspClient();
      if (!client) return null;
      const result = await client.request(
        'textDocument/prepareRename',
        { textDocument: { uri: model.uri.toString() }, position: toLspPosition(position) },
        token,
      );
      if (!result) return null;
      if (result.range) {
        return {
          range: toMonacoRange(result.range),
          text: result.placeholder ?? '',
        };
      }
      if (result.start && result.end) {
        const word = model.getWordAtPosition(position);
        return { range: toMonacoRange(result), text: word?.word ?? '' };
      }
      if (result.defaultBehavior) {
        const word = model.getWordAtPosition(position);
        if (!word) return null;
        return {
          range: new monaco.Range(
            position.lineNumber,
            word.startColumn,
            position.lineNumber,
            word.endColumn,
          ),
          text: word.word,
        };
      }
      return null;
    },
    async provideRenameEdits(model, position, newName, token) {
      const client = getActiveLspClient();
      if (!client) {
        return { edits: [], rejectReason: 'Языковой сервер недоступен' };
      }
      const edit = await client.request(
        'textDocument/rename',
        {
          textDocument: { uri: model.uri.toString() },
          position: toLspPosition(position),
          newName,
        },
        token,
      );
      if (!edit) {
        return { edits: [], rejectReason: 'Переименование недоступно в этой позиции' };
      }
      const result = await applyWorkspaceEditClient(edit);
      if (!result.applied) {
        return { edits: [], rejectReason: result.failureReason ?? 'Не удалось применить переименование' };
      }
      // Правки уже применены к моделям и файлам; возвращаем пустой список,
      // чтобы Monaco не применил их повторно.
      return { edits: [] };
    },
  });
}

function registerCodeActions(languageId: string) {
  ensureGlobalCommands();
  monaco.languages.registerCodeActionProvider(languageId, {
    async provideCodeActions(model, range, context, token) {
      const client = getActiveLspClient();
      if (!client) return { actions: [], dispose: () => undefined };
      const result = await client.request(
        'textDocument/codeAction',
        {
          textDocument: { uri: model.uri.toString() },
          range: toLspRange(range),
          context: {
            diagnostics: convertDiagnosticsFromMarkers(context.markers),
            triggerKind: context.trigger === 1 ? 1 : 2,
            only: context.only ? [String(context.only)] : undefined,
          },
        },
        token,
      );
      const list = Array.isArray(result) ? result : [];
      const actions = list.map(toMonacoCodeAction).filter(Boolean) as Monaco.languages.CodeAction[];
      return { actions, dispose: () => undefined };
    },
  });
}

function registerFormatting(languageId: string) {
  monaco.languages.registerDocumentFormattingEditProvider(languageId, {
    async provideDocumentFormattingEdits(model, options, token) {
      const client = getActiveLspClient();
      if (!client) return null;
      const result = await client.request(
        'textDocument/formatting',
        {
          textDocument: { uri: model.uri.toString() },
          options: {
            tabSize: options.tabSize,
            insertSpaces: options.insertSpaces,
          },
        },
        token,
      );
      return result ? toLspTextEdits(result, model) : null;
    },
  });
  monaco.languages.registerDocumentRangeFormattingEditProvider(languageId, {
    async provideDocumentRangeFormattingEdits(model, range, options, token) {
      const client = getActiveLspClient();
      if (!client) return null;
      const result = await client.request(
        'textDocument/rangeFormatting',
        {
          textDocument: { uri: model.uri.toString() },
          range: toLspRange(range),
          options: {
            tabSize: options.tabSize,
            insertSpaces: options.insertSpaces,
          },
        },
        token,
      );
      return result ? toLspTextEdits(result, model) : null;
    },
  });
  monaco.languages.registerOnTypeFormattingEditProvider(languageId, {
    autoFormatTriggerCharacters: [';', '}', '\n'],
    async provideOnTypeFormattingEdits(model, position, ch, options, token) {
      const client = getActiveLspClient();
      if (!client) return null;
      const result = await client.request(
        'textDocument/onTypeFormatting',
        {
          textDocument: { uri: model.uri.toString() },
          position: toLspPosition(position),
          ch,
          options: {
            tabSize: options.tabSize,
            insertSpaces: options.insertSpaces,
          },
        },
        token,
      );
      return result ? toLspTextEdits(result, model) : null;
    },
  });
}

function registerSemanticTokens(languageId: string) {
  const emitter = emitterFor(semanticTokensEmitters, languageId);
  monaco.languages.registerDocumentSemanticTokensProvider(languageId, {
    onDidChange: emitter.event,
    getLegend() {
      return {
        tokenTypes: [...SEMANTIC_TOKEN_TYPES],
        tokenModifiers: [...SEMANTIC_TOKEN_MODIFIERS],
      };
    },
    async provideDocumentSemanticTokens(model, _previousResultId, token) {
      if (!useEditorStore.getState().settings.semanticHighlighting) return null;
      const threshold = useEditorStore.getState().settings.largeFileThreshold;
      if (model.getValueLength() > threshold) return null;
      const client = getActiveLspClient();
      if (!client) return null;
      const result = await client.request(
        'textDocument/semanticTokens/full',
        { textDocument: { uri: model.uri.toString() } },
        token,
      );
      if (!result || !Array.isArray(result.data) || result.data.length === 0) return null;
      return {
        resultId: `${model.getVersionId()}:${result.resultId ?? ''}`,
        data: new Uint32Array(result.data),
      };
    },
    releaseDocumentSemanticTokens() {
      // нет внешних ресурсов
    },
  });
}

function convertInlayHint(hint: any, model: Monaco.editor.ITextModel): Monaco.languages.InlayHint | null {
  if (!hint || !hint.position) return null;
  let label: string | Monaco.languages.InlayHintLabelPart[];
  if (typeof hint.label === 'string') {
    label = hint.label;
  } else if (Array.isArray(hint.label)) {
    label = hint.label.map((part: any) => ({
      label: String(part.value ?? part.label ?? ''),
      tooltip: part.tooltip ? markdownFromLsp(part.tooltip) : undefined,
      command: part.command ? toMonacoCommand(part.command, model, new monaco.Position(1, 1)) : undefined,
      location:
        part.location && part.location.uri
          ? { uri: monaco.Uri.parse(part.location.uri), range: toMonacoRange(part.location.range) }
          : undefined,
    }));
  } else {
    label = String(hint.label ?? '');
  }
  const result: any = {
    position: toMonacoPosition(hint.position),
    label,
    kind: hint.kind === 1 ? 1 : hint.kind === 2 ? 2 : undefined,
    paddingLeft: hint.paddingLeft,
    paddingRight: hint.paddingRight,
    tooltip: hint.tooltip ? markdownFromLsp(hint.tooltip) : undefined,
    textEdits: toLspTextEdits(hint.textEdits ?? [], model),
    data: { hint, uri: model.uri.toString() },
  };
  return result as Monaco.languages.InlayHint;
}

function registerInlayHints(languageId: string) {
  const emitter = emitterFor(inlayHintEmitters, languageId);
  monaco.languages.registerInlayHintsProvider(languageId, {
    displayName: 'Языковой сервер',
    onDidChangeInlayHints: emitter.event,
    async provideInlayHints(model, range, token) {
      if (!useEditorStore.getState().settings.inlayHints) {
        return { hints: [], dispose: () => undefined };
      }
      if (model.getValueLength() > useEditorStore.getState().settings.largeFileThreshold) {
        return { hints: [], dispose: () => undefined };
      }
      const client = getActiveLspClient();
      if (!client) return { hints: [], dispose: () => undefined };
      const fullRange = model.getFullModelRange();
      const result = await client.request(
        'textDocument/inlayHint',
        {
          textDocument: { uri: model.uri.toString() },
          range: toLspRange(fullRange),
        },
        token,
      );
      if (!Array.isArray(result)) return { hints: [], dispose: () => undefined };
      const hints = result
        .map((hint: any) => convertInlayHint(hint, model))
        .filter(Boolean) as Monaco.languages.InlayHint[];
      return { hints, dispose: () => undefined };
    },
    async resolveInlayHint(hint, token) {
      const client = getActiveLspClient();
      const stored = (hint as any).data as { hint?: any; uri?: string } | undefined;
      const raw = stored?.hint;
      if (!client || !raw) return hint;
      const resolved = await client.request('inlayHint/resolve', raw, token);
      if (!resolved) return hint;
      const model =
        (stored?.uri ? monaco.editor.getModel(monaco.Uri.parse(stored.uri)) : null) ??
        monaco.editor.getModels()[0];
      if (!model) return hint;
      const converted = convertInlayHint(resolved, model);
      return converted ? { ...hint, ...converted, data: stored } : hint;
    },
  });
}

function convertDocumentSymbol(symbol: any): Monaco.languages.DocumentSymbol | null {
  if (!symbol) return null;
  const range = symbol.range ?? symbol.location?.range;
  const selectionRange = symbol.selectionRange ?? range;
  if (!range) return null;
  const result: any = {
    name: String(symbol.name ?? ''),
    detail: symbol.detail ?? symbol.containerName ?? '',
    kind: Math.max(0, (symbol.kind ?? 12) - 1),
    tags: Array.isArray(symbol.tags) ? symbol.tags.filter((tag: number) => tag === 1) : undefined,
    range: toMonacoRange(range),
    selectionRange: toMonacoRange(selectionRange),
    children: Array.isArray(symbol.children)
      ? (symbol.children.map(convertDocumentSymbol).filter(Boolean) as Monaco.languages.DocumentSymbol[])
      : undefined,
  };
  return result as Monaco.languages.DocumentSymbol;
}

function registerDocumentSymbols(languageId: string) {
  monaco.languages.registerDocumentSymbolProvider(languageId, {
    displayName: 'Языковой сервер',
    async provideDocumentSymbols(model, token) {
      const client = getActiveLspClient();
      if (!client) return null;
      const result = await client.request(
        'textDocument/documentSymbol',
        { textDocument: { uri: model.uri.toString() } },
        token,
      );
      if (!Array.isArray(result)) return null;
      const symbols = result
        .map(convertDocumentSymbol)
        .filter(Boolean) as Monaco.languages.DocumentSymbol[];
      return symbols;
    },
  });
}

function registerFolding(languageId: string) {
  monaco.languages.registerFoldingRangeProvider(languageId, {
    async provideFoldingRanges(model, _context, token) {
      const client = getActiveLspClient();
      if (!client) return null;
      const result = await client.request(
        'textDocument/foldingRange',
        { textDocument: { uri: model.uri.toString() } },
        token,
      );
      if (!Array.isArray(result)) return null;
      return result
        .filter((range: any) => typeof range.startLine === 'number')
        .map((range: any) => ({
          start: range.startLine + 1,
          end: (range.endLine ?? range.startLine) + 1,
          kind: range.kind,
        }));
    },
  });
}

function registerSelectionRanges(languageId: string) {
  monaco.languages.registerSelectionRangeProvider(languageId, {
    async provideSelectionRanges(model, positions, token) {
      const client = getActiveLspClient();
      if (!client) return [];
      const result = await client.request(
        'textDocument/selectionRange',
        {
          textDocument: { uri: model.uri.toString() },
          positions: positions.map(toLspPosition),
        },
        token,
      );
      if (!Array.isArray(result)) return [];
      return result.map((selectionRange: any) => {
        const ranges: Monaco.languages.SelectionRange[] = [];
        let current = selectionRange;
        while (current?.range) {
          ranges.push({ range: toMonacoRange(current.range) });
          current = current.parent;
        }
        return ranges.reverse();
      });
    },
  });
}

function registerLinkedEditing(languageId: string) {
  monaco.languages.registerLinkedEditingRangeProvider(languageId, {
    async provideLinkedEditingRanges(model, position, token) {
      const client = getActiveLspClient();
      if (!client) return null;
      const result = await client.request(
        'textDocument/linkedEditingRange',
        { textDocument: { uri: model.uri.toString() }, position: toLspPosition(position) },
        token,
      );
      if (!result || !Array.isArray(result.ranges)) return null;
      return {
        ranges: result.ranges.map(toMonacoRange),
        wordPattern: result.wordPattern ? new RegExp(result.wordPattern) : undefined,
      };
    },
  });
}

const documentLinkData = new WeakMap<object, any>();

function registerDocumentLinks(languageId: string) {
  monaco.languages.registerLinkProvider(languageId, {
    async provideLinks(model, token) {
      const client = getActiveLspClient();
      if (!client) return null;
      const result = await client.request(
        'textDocument/documentLink',
        { textDocument: { uri: model.uri.toString() } },
        token,
      );
      if (!Array.isArray(result) || result.length === 0) return null;
      const links: Monaco.languages.ILink[] = result.map((link: any) => {
        const clientLink: Monaco.languages.ILink = {
          range: toMonacoRange(link.range),
          url: link.target ? monaco.Uri.parse(link.target) : undefined,
          tooltip: link.tooltip,
        };
        documentLinkData.set(clientLink, link);
        return clientLink;
      });
      return { links };
    },
    async resolveLink(link) {
      const client = getActiveLspClient();
      const raw = documentLinkData.get(link);
      if (!client || !raw) return link;
      const resolved = await client.request('documentLink/resolve', raw);
      if (!resolved?.target) return link;
      return { ...link, url: monaco.Uri.parse(resolved.target), tooltip: resolved.tooltip ?? link.tooltip };
    },
  });
}

function convertCodeLens(lens: any): Monaco.languages.CodeLens {
  const result: any = {
    range: toMonacoRange(lens.range),
    id: lens.data ? String(lens.data) : undefined,
  };
  if (lens.command) {
    const registered = toMonacoLensCommand(lens.command);
    if (registered) result.command = registered;
  }
  result._raw = lens;
  return result as Monaco.languages.CodeLens;
}

const codeLensCommandRegistry = new Map<string, any>();
let codeLensCommandSeq = 0;

function toMonacoLensCommand(command: any): Monaco.languages.Command | undefined {
  if (!command || typeof command.command !== 'string') return undefined;
  const id = `dev-brain.lsp.lensCommand.${++codeLensCommandSeq}`;
  codeLensCommandRegistry.set(id, { command: command.command, arguments: command.arguments ?? [] });
  try {
    monaco.editor.registerCommand(id, () => {
      const entry = codeLensCommandRegistry.get(id);
      if (entry) void executeLspCommand(entry.command, entry.arguments);
    });
  } catch {
    // уже зарегистрирована
  }
  return { id, title: command.title ?? command.command, arguments: [] };
}

function registerCodeLens(languageId: string) {
  const emitter = emitterFor(codeLensEmitters, languageId);
  monaco.languages.registerCodeLensProvider(languageId, {
    onDidChange: emitter.event,
    async provideCodeLenses(model, token) {
      const client = getActiveLspClient();
      if (!client) return { lenses: [], dispose: () => undefined };
      const result = await client.request(
        'textDocument/codeLens',
        { textDocument: { uri: model.uri.toString() } },
        token,
      );
      if (!Array.isArray(result)) return { lenses: [], dispose: () => undefined };
      return {
        lenses: result.map(convertCodeLens),
        dispose: () => undefined,
      };
    },
    async resolveCodeLens(model, lens, token) {
      const client = getActiveLspClient();
      const raw = (lens as any)._raw;
      if (!client || !raw) return lens;
      const resolved = await client.request('codeLens/resolve', raw, token);
      if (!resolved) return lens;
      const converted = convertCodeLens(resolved);
      return { ...lens, ...converted, _raw: resolved } as Monaco.languages.CodeLens;
    },
  });
}

function registerDocumentLinksForLanguage(languageId: string) {
  registerDocumentLinks(languageId);
}

/* --------------------------------- public API --------------------------------- */

export function registerLspProvidersForLanguage(
  language: LanguageDto,
  snapshot: LanguageRegistrySnapshot,
) {
  void snapshot;
  const languageId = language.id;
  const caps = language.capabilities;
  const features = registered.get(languageId) ?? new Set<string>();
  void features;

  if (caps.diagnostics) {
    // Диагностика приходит push-нотификациями и раскладывается в маркеры
    // координатором runtime — отдельный Monaco-провайдер не нужен.
    markFeature(languageId, 'diagnostics');
  }
  if (caps.completion && !hasFeature(languageId, 'completion')) {
    markFeature(languageId, 'completion');
    registerCompletion(languageId);
  }
  if (caps.hover && !hasFeature(languageId, 'hover')) {
    markFeature(languageId, 'hover');
    registerHover(languageId);
  }
  if (caps.signatureHelp && !hasFeature(languageId, 'signatureHelp')) {
    markFeature(languageId, 'signatureHelp');
    registerSignatureHelp(languageId);
  }
  if (caps.definition && !hasFeature(languageId, 'definition')) {
    markFeature(languageId, 'definition');
    registerNavigation('definition', languageId);
  }
  if (caps.references && !hasFeature(languageId, 'references')) {
    markFeature(languageId, 'references');
    registerReferences(languageId);
  }
  if (caps.rename && !hasFeature(languageId, 'rename')) {
    markFeature(languageId, 'rename');
    registerRename(languageId);
  }
  if (caps.codeActions && !hasFeature(languageId, 'codeActions')) {
    markFeature(languageId, 'codeActions');
    registerCodeActions(languageId);
  }
  if (caps.formatting && !hasFeature(languageId, 'formatting')) {
    markFeature(languageId, 'formatting');
    registerFormatting(languageId);
  }
  if (caps.semanticTokens && !hasFeature(languageId, 'semanticTokens')) {
    markFeature(languageId, 'semanticTokens');
    registerSemanticTokens(languageId);
  }
  if (caps.inlayHints && !hasFeature(languageId, 'inlayHints')) {
    markFeature(languageId, 'inlayHints');
    registerInlayHints(languageId);
  }
  if (caps.symbols && !hasFeature(languageId, 'symbols')) {
    markFeature(languageId, 'symbols');
    registerDocumentSymbols(languageId);
  }
  if (caps.folding && !hasFeature(languageId, 'folding')) {
    markFeature(languageId, 'folding');
    registerFolding(languageId);
  }
  if (caps.selectionRange && !hasFeature(languageId, 'selectionRange')) {
    markFeature(languageId, 'selectionRange');
    registerSelectionRanges(languageId);
  }
  if (caps.linkedEditing && !hasFeature(languageId, 'linkedEditing')) {
    markFeature(languageId, 'linkedEditing');
    registerLinkedEditing(languageId);
  }
  if (caps.documentLinks && !hasFeature(languageId, 'documentLinks')) {
    markFeature(languageId, 'documentLinks');
    registerDocumentLinksForLanguage(languageId);
  }
  if (caps.codeLens && !hasFeature(languageId, 'codeLens')) {
    markFeature(languageId, 'codeLens');
    registerCodeLens(languageId);
  }
  if (hasFeature(languageId, 'referenceProvider') === false) {
    markFeature(languageId, 'referenceProvider');
  }
  if (caps.references && !hasFeature(languageId, 'documentHighlight')) {
    markFeature(languageId, 'documentHighlight');
    registerDocumentHighlight(languageId);
  }
}
