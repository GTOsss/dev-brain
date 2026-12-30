import { monaco } from './setup';
import type * as Monaco from 'monaco-editor';
import type { TextDocumentContentChangeEvent } from 'vscode-languageserver-protocol';

export interface EditorModelMeta {
  uri: string;
  projectId: string;
  relativePath: string;
  fullPath: string;
  name: string;
  mtimeMs: number;
  size: number;
  binary: boolean;
  truncated: boolean;
  languageId: string;
}

export interface ModelChangeEvent {
  uri: string;
  model: Monaco.editor.ITextModel;
  contentChanges: TextDocumentContentChangeEvent[];
  version: number;
}

type ModelListener = (payload: { model: Monaco.editor.ITextModel; meta: EditorModelMeta }) => void;

function monacoUri(uri: string): Monaco.Uri {
  return monaco.Uri.parse(uri);
}

/**
 * Одна ITextModel Monaco на файл; URI = реальный file:// URI проекта.
 * Отслеживает сохранённую версию (dirty) и освобождает модели при закрытии.
 */
class EditorModelService {
  private readonly metas = new Map<string, EditorModelMeta>();
  private readonly savedAltVersions = new Map<string, number>();
  private readonly contentListeners = new Map<string, Monaco.IDisposable>();
  private readonly openListeners = new Set<ModelListener>();
  private readonly closeListeners = new Set<(uri: string) => void>();
  private readonly changeListeners = new Set<(event: ModelChangeEvent) => void>();
  private readonly stateListeners = new Set<(uri: string, dirty: boolean) => void>();

  onDidOpenModel(listener: ModelListener) {
    this.openListeners.add(listener);
    return () => {
      this.openListeners.delete(listener);
    };
  }

  onDidCloseModel(listener: (uri: string) => void) {
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  onDidChangeContent(listener: (event: ModelChangeEvent) => void) {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  onDidChangeDirty(listener: (uri: string, dirty: boolean) => void) {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  getMeta(uri: string): EditorModelMeta | undefined {
    return this.metas.get(uri);
  }

  getModel(uri: string): Monaco.editor.ITextModel | null {
    return monaco.editor.getModel(monacoUri(uri));
  }

  getModelByMeta(meta: EditorModelMeta): Monaco.editor.ITextModel | null {
    return this.getModel(meta.uri);
  }

  listMetas(): EditorModelMeta[] {
    return Array.from(this.metas.values());
  }

  listModels(): Array<{ model: Monaco.editor.ITextModel; meta: EditorModelMeta }> {
    const result: Array<{ model: Monaco.editor.ITextModel; meta: EditorModelMeta }> = [];
    for (const meta of this.metas.values()) {
      const model = this.getModel(meta.uri);
      if (model) result.push({ model, meta });
    }
    return result;
  }

  has(uri: string) {
    return this.metas.has(uri);
  }

  isDirty(uri: string): boolean {
    const model = this.getModel(uri);
    if (!model) return false;
    const saved = this.savedAltVersions.get(uri);
    return saved !== undefined && model.getAlternativeVersionId() !== saved;
  }

  createOrReplaceModel(input: {
    projectId: string;
    relativePath: string;
    fullPath: string;
    uri: string;
    content: string;
    languageId: string;
    mtimeMs: number;
    size: number;
    binary: boolean;
    truncated: boolean;
    markSaved?: boolean;
  }): Monaco.editor.ITextModel {
    const existing = this.getModel(input.uri);
    const meta: EditorModelMeta = {
      uri: input.uri,
      projectId: input.projectId,
      relativePath: input.relativePath,
      fullPath: input.fullPath,
      name: input.relativePath.split('/').pop() || input.relativePath,
      mtimeMs: input.mtimeMs,
      size: input.size,
      binary: input.binary,
      truncated: input.truncated,
      languageId: input.languageId,
    };
    let model: Monaco.editor.ITextModel;
    if (existing) {
      model = existing;
      if (existing.getLanguageId() !== input.languageId) {
        monaco.editor.setModelLanguage(existing, input.languageId);
      }
      if (existing.getValue() !== input.content) {
        existing.setValue(input.content);
      }
    } else {
      model = monaco.editor.createModel(input.content, input.languageId, monacoUri(input.uri));
    }
    this.metas.set(input.uri, meta);
    if (input.markSaved !== false) {
      this.savedAltVersions.set(input.uri, model.getAlternativeVersionId());
    } else if (!this.savedAltVersions.has(input.uri)) {
      this.savedAltVersions.set(input.uri, -1);
    }
    if (!this.contentListeners.has(input.uri)) {
      const disposable = model.onDidChangeContent((event) => {
        void this.handleContentChange(input.uri, event);
      });
      this.contentListeners.set(input.uri, disposable);
    }
    const payload = { model, meta };
    for (const listener of this.openListeners) {
      try {
        listener(payload);
      } catch {
        // слушатель не должен ломать открытие модели
      }
    }
    return model;
  }

  private handleContentChange(uri: string, event: Monaco.editor.IModelContentChangedEvent) {
    const model = this.getModel(uri);
    if (!model) return;
    const version = model.getVersionId();
    const contentChanges: TextDocumentContentChangeEvent[] = (event.changes ?? []).map((change) => ({
      range: {
        start: {
          line: change.range.startLineNumber - 1,
          character: change.range.startColumn - 1,
        },
        end: {
          line: change.range.endLineNumber - 1,
          character: change.range.endColumn - 1,
        },
      },
      rangeLength: change.rangeLength,
      text: change.text,
    }));
    for (const listener of this.changeListeners) {
      try {
        listener({ uri, model, contentChanges, version });
      } catch {
        // игнорируем ошибки слушателя
      }
    }
    const dirty = this.isDirty(uri);
    for (const listener of this.stateListeners) {
      try {
        listener(uri, dirty);
      } catch {
        // игнорируем
      }
    }
  }

  updateMeta(uri: string, patch: Partial<EditorModelMeta>) {
    const meta = this.metas.get(uri);
    if (!meta) return;
    this.metas.set(uri, { ...meta, ...patch });
  }

  markSaved(uri: string, mtimeMs?: number, size?: number, altVersionId?: number) {
    const model = this.getModel(uri);
    if (model) {
      this.savedAltVersions.set(
        uri,
        altVersionId !== undefined ? altVersionId : model.getAlternativeVersionId(),
      );
    }
    const meta = this.metas.get(uri);
    if (meta) {
      this.metas.set(uri, {
        ...meta,
        ...(mtimeMs !== undefined ? { mtimeMs } : {}),
        ...(size !== undefined ? { size } : {}),
      });
    }
    const dirty = this.isDirty(uri);
    for (const listener of this.stateListeners) {
      try {
        listener(uri, dirty);
      } catch {
        // игнорируем
      }
    }
  }

  /** Помечает модель как изменённую (используется при восстановлении черновика). */
  markUnsaved(uri: string) {
    const model = this.getModel(uri);
    if (!model) return;
    this.savedAltVersions.set(uri, model.getAlternativeVersionId() - 1);
    for (const listener of this.stateListeners) {
      try {
        listener(uri, true);
      } catch {
        // игнорируем
      }
    }
  }

  setLanguage(uri: string, languageId: string) {
    const model = this.getModel(uri);
    const meta = this.metas.get(uri);
    if (!model || !meta) return;
    if (model.getLanguageId() !== languageId) {
      monaco.editor.setModelLanguage(model, languageId);
    }
    this.metas.set(uri, { ...meta, languageId });
  }

  replaceContentPreservingUndo(uri: string, content: string, markSaved = true) {
    const model = this.getModel(uri);
    if (!model) return;
    if (model.getValue() !== content) {
      const fullRange = model.getFullModelRange();
      model.pushEditOperations(
        [],
        [{ range: fullRange, text: content }],
        () => null,
      );
    }
    if (markSaved) this.markSaved(uri);
  }

  disposeModel(uri: string) {
    const meta = this.metas.get(uri);
    const model = this.getModel(uri);
    this.contentListeners.get(uri)?.dispose();
    this.contentListeners.delete(uri);
    this.metas.delete(uri);
    this.savedAltVersions.delete(uri);
    if (model) {
      model.dispose();
    }
    if (meta) {
      for (const listener of this.closeListeners) {
        try {
          listener(uri);
        } catch {
          // игнорируем
        }
      }
    }
  }

  disposeProject(projectId: string) {
    for (const meta of Array.from(this.metas.values())) {
      if (meta.projectId === projectId) {
        this.disposeModel(meta.uri);
      }
    }
  }

  disposeAll() {
    for (const uri of Array.from(this.metas.keys())) {
      this.disposeModel(uri);
    }
  }
}

export const editorModelService = new EditorModelService();
