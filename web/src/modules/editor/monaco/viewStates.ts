import type * as Monaco from 'monaco-editor';

/**
 * Состояние просмотра редактора (курсор, выделение, скролл) по URI модели.
 * Хранится вне React-компонента, чтобы позиция курсора в файле не терялась
 * при переключении панелей (редактор <-> AI-чаты <-> коммит).
 */
const viewStates = new Map<string, Monaco.editor.ICodeEditorViewState>();

export const editorViewStates = {
  get(uri: string): Monaco.editor.ICodeEditorViewState | null {
    return viewStates.get(uri) ?? null;
  },
  set(uri: string, state: Monaco.editor.ICodeEditorViewState | null) {
    if (state) viewStates.set(uri, state);
    else viewStates.delete(uri);
  },
  delete(uri: string) {
    viewStates.delete(uri);
  },
  rename(oldUri: string, newUri: string) {
    const state = viewStates.get(oldUri);
    if (!state) return;
    viewStates.delete(oldUri);
    viewStates.set(newUri, state);
  },
  clear() {
    viewStates.clear();
  },
};
