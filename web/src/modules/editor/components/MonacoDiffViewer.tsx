import { useEffect, useRef } from 'react';
import { monaco, applyEditorTheme } from '../monaco/setup';
import { useEditorStore } from '../store';

interface MonacoDiffViewerProps {
  oldContent: string;
  newContent: string;
  path: string;
}

function languageIdFromPath(filePath: string) {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'typescriptreact';
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) return 'typescript';
  if (lower.endsWith('.jsx')) return 'javascriptreact';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'javascript';
  if (lower.endsWith('.jsonc') || lower.endsWith('tsconfig.json')) return 'jsonc';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
  return 'plaintext';
}

export function MonacoDiffViewer({ oldContent, newContent, path }: MonacoDiffViewerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    applyEditorTheme(useEditorStore.getState().settings.theme);
    const languageId = languageIdFromPath(path);
    const original = monaco.editor.createModel(oldContent, languageId);
    const modified = monaco.editor.createModel(newContent, languageId);
    const diffEditor = monaco.editor.createDiffEditor(container, {
      automaticLayout: true,
      readOnly: true,
      renderSideBySide: true,
      ignoreTrimWhitespace: false,
      originalEditable: false,
      enableSplitViewResizing: true,
      theme: useEditorStore.getState().settings.theme,
      fontFamily: useEditorStore.getState().settings.fontFamily,
      fontSize: useEditorStore.getState().settings.fontSize,
      fontLigatures: false,
      lineHeight: useEditorStore.getState().settings.lineHeight,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      renderOverviewRuler: true,
    });
    diffEditor.setModel({ original, modified });
    const originalEditor = diffEditor.getOriginalEditor();
    const modifiedEditor = diffEditor.getModifiedEditor();
    originalEditor?.updateOptions({ readOnly: true });
    modifiedEditor?.updateOptions({ readOnly: true });
    return () => {
      diffEditor.dispose();
      original.dispose();
      modified.dispose();
    };
  }, [oldContent, newContent, path]);

  return <div ref={containerRef} className="h-full min-h-0 w-full flex-1" />;
}
