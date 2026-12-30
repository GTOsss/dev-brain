import { useEffect, useRef } from 'react';
import { monaco, applyEditorTheme } from '@/modules/editor/monaco/setup';
import { editorModelService } from '@/modules/editor/monaco/modelService';
import { editorViewStates } from '@/modules/editor/monaco/viewStates';
import { installWebStormMultiCursor } from '@/modules/editor/monaco/webstormMultiCursor';
import type { GitNavigateChange } from '@/modules/editor/git/useGitDecorations';
import { useEditorStore } from '@/modules/editor/store';
import { useSpecStore } from '../store';

interface SpecSourceEditorProps {
  uri: string;
  /** Идентификатор запроса фокуса из дерева задач/спецификации (Enter/Esc). */
  focusRequestId?: number | null;
  /** Навигация по Git-изменениям (хук `useGitDecorations` живёт в `SpecMainView`). */
  navigateGitChange: GitNavigateChange;
}

/**
 * Редактируемый исходник файла спецификации (Monaco) поверх модели
 * `editorModelService`/`documentService` — с автосохранением, черновиками и
 * конфликтами редактора, без отдельной вкладки в общей области редактора.
 */
export function SpecSourceEditor({
  uri,
  focusRequestId = null,
  navigateGitChange,
}: SpecSourceEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<ReturnType<typeof monaco.editor.create> | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const model = editorModelService.getModel(uri);
    if (!model) return;
    const settings = useEditorStore.getState().settings;
    const meta = editorModelService.getMeta(uri);
    applyEditorTheme(settings.theme);
    const editor = monaco.editor.create(container, {
      model,
      automaticLayout: true,
      theme: settings.theme,
      fontFamily: settings.fontFamily,
      fontSize: settings.fontSize,
      lineHeight: settings.lineHeight,
      tabSize: settings.tabSize,
      insertSpaces: settings.insertSpaces,
      minimap: { enabled: false },
      wordWrap: 'on',
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      renderWhitespace: 'selection',
      renderLineHighlight: 'all',
      glyphMargin: true,
      overviewRulerLanes: 3,
      padding: { top: 8, bottom: 8 },
      fixedOverflowWidgets: true,
      multiCursorModifier: 'alt',
      multiCursorMergeOverlapping: true,
      multiCursorPaste: 'spread',
      readOnly: Boolean(meta?.truncated),
      unicodeHighlight: {
        ambiguousCharacters: false,
        invisibleCharacters: true,
        nonBasicASCII: false,
        includeComments: false,
        includeStrings: false,
      },
    });

    editorRef.current = editor;
    const multiCursorDisposable = installWebStormMultiCursor(editor);

    const viewState = editorViewStates.get(uri);
    if (viewState) editor.restoreViewState(viewState);

    const scrollable = container.querySelector<HTMLElement>('.monaco-scrollable-element');
    if (scrollable) scrollable.setAttribute('data-spec-preview-scroll', 'true');

    const unsubscribe = useEditorStore.subscribe((state, previous) => {
      if (state.settings === previous.settings) return;
      applyEditorTheme(state.settings.theme);
      editor.updateOptions({
        theme: state.settings.theme,
        fontFamily: state.settings.fontFamily,
        fontSize: state.settings.fontSize,
        lineHeight: state.settings.lineHeight,
        tabSize: state.settings.tabSize,
        insertSpaces: state.settings.insertSpaces,
      });
    });

    return () => {
      unsubscribe();
      multiCursorDisposable.dispose();
      const currentModel = editor.getModel();
      if (currentModel) {
        editorViewStates.set(uri, editor.saveViewState());
      }
      editorRef.current = null;
      editor.dispose();
    };
  }, [uri]);

  useEffect(() => {
    if (focusRequestId === null) return;
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    useSpecStore.getState().consumeEditorFocusRequest(focusRequestId);
  }, [focusRequestId, uri]);

  // Глобальная команда перехода по Git-изменениям (Ctrl+Shift+Alt+стрелки).
  useEffect(() => {
    const onGitChange = (event: Event) => {
      const direction = (event as CustomEvent<{ direction?: 'next' | 'prev' }>).detail
        ?.direction;
      if (direction === 'next' || direction === 'prev') {
        navigateGitChange(editorRef.current, direction);
      }
    };
    window.addEventListener('dev-brain:git-change', onGitChange);
    return () => window.removeEventListener('dev-brain:git-change', onGitChange);
  }, [navigateGitChange]);

  return (
    <div
      ref={containerRef}
      data-spec-source-editor="true"
      className="h-full min-h-0 w-full"
    />
  );
}
