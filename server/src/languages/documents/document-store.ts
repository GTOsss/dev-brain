import { Injectable } from '@nestjs/common';
import { TextDocument } from 'vscode-languageserver-textdocument';
import type {
  TextDocumentContentChangeEvent,
  Position,
  Range,
} from 'vscode-languageserver-protocol';

export interface DocumentSnapshot {
  uri: string;
  languageId: string;
  version: number;
  text: string;
}

/**
 * Зеркало открытых документов (UTF-16 позиции, инкрементальные правки).
 * Источник истины — несохранённый буфер клиента; провайдеры читают отсюда.
 */
@Injectable()
export class DocumentStore {
  private readonly documents = new Map<string, TextDocument>();
  private readonly languages = new Map<string, string>();
  private readonly changeListeners = new Set<
    (event: { uri: string; version: number; changes: TextDocumentContentChangeEvent[] }) => void
  >();

  onDidChange(
    listener: (event: { uri: string; version: number; changes: TextDocumentContentChangeEvent[] }) => void,
  ) {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  open(uri: string, languageId: string, version: number, text: string): TextDocument {
    const existing = this.documents.get(uri);
    if (existing) {
      // Повторный didOpen: обновляем содержимое, но не ломаем версию
      const updated = TextDocument.create(uri, languageId, Math.max(version, existing.version), text);
      this.documents.set(uri, updated);
      this.languages.set(uri, languageId);
      return updated;
    }
    const document = TextDocument.create(uri, languageId, version, text);
    this.documents.set(uri, document);
    this.languages.set(uri, languageId);
    return document;
  }

  /**
   * Применяет изменения к зеркалу. Возвращает null, если версия устарела
   * (нарушена монотонность) — такое изменение игнорируется.
   */
  change(
    uri: string,
    version: number,
    changes: TextDocumentContentChangeEvent[],
  ): TextDocument | null {
    const document = this.documents.get(uri);
    if (!document) return null;
    if (version <= document.version) return null;
    const updated = TextDocument.update(document, changes, version);
    this.documents.set(uri, updated);
    for (const listener of this.changeListeners) {
      try {
        listener({ uri, version, changes });
      } catch {
        // слушатель не должен ломать документооборот
      }
    }
    return updated;
  }

  close(uri: string): boolean {
    const existed = this.documents.delete(uri);
    this.languages.delete(uri);
    return existed;
  }

  get(uri: string): TextDocument | undefined {
    return this.documents.get(uri);
  }

  getLanguageId(uri: string): string | undefined {
    return this.languages.get(uri);
  }

  list(): TextDocument[] {
    return Array.from(this.documents.values());
  }

  listByLanguage(languageId: string): TextDocument[] {
    return this.list().filter((doc) => doc.languageId === languageId);
  }

  has(uri: string): boolean {
    return this.documents.has(uri);
  }

  getText(uri: string): string | undefined {
    return this.documents.get(uri)?.getText();
  }

  getVersion(uri: string): number | undefined {
    return this.documents.get(uri)?.version;
  }

  snapshot(uri: string): DocumentSnapshot | undefined {
    const doc = this.documents.get(uri);
    if (!doc) return undefined;
    return {
      uri: doc.uri,
      languageId: doc.languageId,
      version: doc.version,
      text: doc.getText(),
    };
  }

  clear() {
    this.documents.clear();
    this.languages.clear();
  }

  offsetAt(uri: string, position: Position): number | undefined {
    const doc = this.documents.get(uri);
    return doc ? doc.offsetAt(position) : undefined;
  }

  positionAt(uri: string, offset: number): Position | undefined {
    const doc = this.documents.get(uri);
    return doc ? doc.positionAt(offset) : undefined;
  }

  range(uri: string): Range | undefined {
    const doc = this.documents.get(uri);
    if (!doc) return undefined;
    return {
      start: { line: 0, character: 0 },
      end: doc.positionAt(doc.getText().length),
    };
  }
}
