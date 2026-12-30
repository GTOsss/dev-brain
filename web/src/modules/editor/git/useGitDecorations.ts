import { useCallback, useEffect, useRef, useState } from 'react';
import type * as Monaco from 'monaco-editor';
import { api } from '@/shared/api/client';
import type { ProjectGitHeadContent } from '@/shared/types';
import { monaco } from '../monaco/setup';
import { editorModelService } from '../monaco/modelService';
import { computeGitChangeBlocks, type GitChangeBlock } from './gitChanges';
import { buildGitDecorations } from './gitDecorations';

/** Дебаунс пересчёта diff при вводе текста (мс). */
const RECOMPUTE_DEBOUNCE_MS = 180;

export type GitChangeDirection = 'next' | 'prev';

export interface UseGitDecorationsOptions {
  projectId: string | null;
  uri: string | null;
  relativePath: string | null;
  /** Файл игнорируется Git — HEAD не запрашивается, изменений нет. */
  ignored?: boolean;
}

export type GitNavigateChange = (
  editor: Monaco.editor.IStandaloneCodeEditor | null,
  direction: GitChangeDirection,
) => void;

export interface GitDecorationsState {
  blocks: GitChangeBlock[];
  navigateChange: GitNavigateChange;
}

interface GitChangesState {
  uri: string | null;
  blocks: GitChangeBlock[];
}

/**
 * Общая логика git-подсветки в редакторе (EditorArea и SpecMainView/SpecSourceEditor):
 * запрос HEAD активного файла, расчёт блоков изменений, декорации модели Monaco,
 * пересчёт при вводе/возврате фокуса и навигация по изменениям.
 */
export function useGitDecorations({
  projectId,
  uri,
  relativePath,
  ignored = false,
}: UseGitDecorationsOptions): GitDecorationsState {
  const [changes, setChanges] = useState<GitChangesState>({ uri: null, blocks: [] });
  const blocksRef = useRef<GitChangeBlock[]>([]);
  const headRef = useRef<{ uri: string; content: string | null } | null>(null);
  const decorationIdsRef = useRef(new Map<string, string[]>());
  const [headRevision, setHeadRevision] = useState(0);

  const applyBlocks = useCallback((targetUri: string, headContent: string | null) => {
    if (headContent === null) {
      blocksRef.current = [];
      setChanges({ uri: targetUri, blocks: [] });
      return;
    }
    const model = editorModelService.getModel(targetUri);
    if (!model) {
      blocksRef.current = [];
      setChanges({ uri: targetUri, blocks: [] });
      return;
    }
    try {
      const blocks = computeGitChangeBlocks(headContent, model.getValue());
      blocksRef.current = blocks;
      setChanges({ uri: targetUri, blocks });
    } catch {
      blocksRef.current = [];
      setChanges({ uri: targetUri, blocks: [] });
    }
  }, []);

  const navigateChange = useCallback(
    (
      editor: Monaco.editor.IStandaloneCodeEditor | null,
      direction: GitChangeDirection,
    ) => {
      if (!editor) return;
      const blocks = blocksRef.current;
      if (blocks.length === 0) return;
      const currentLine = editor.getPosition()?.lineNumber ?? 1;
      let target: GitChangeBlock | undefined;
      if (direction === 'next') {
        target = blocks.find((block) => block.startLine > currentLine) ?? blocks[0];
      } else {
        target =
          [...blocks].reverse().find((block) => block.startLine < currentLine) ??
          blocks[blocks.length - 1];
      }
      if (!target) return;
      const position = new monaco.Position(target.startLine, 1);
      editor.setPosition(position);
      editor.revealPositionInCenterIfOutsideViewport(position);
      editor.focus();
    },
    [],
  );

  // Загрузка HEAD-версии активного файла и расчёт git-изменений.
  useEffect(() => {
    if (!projectId || !uri || !relativePath) {
      headRef.current = null;
      applyBlocks(uri ?? '', null);
      return;
    }
    if (ignored) {
      headRef.current = { uri, content: null };
      applyBlocks(uri, null);
      return;
    }
    let cancelled = false;
    headRef.current = null;
    applyBlocks(uri, null);
    void (async () => {
      try {
        const result = await api<ProjectGitHeadContent>(
          `/projects/${projectId}/git-head-content?path=${encodeURIComponent(relativePath)}`,
        );
        if (cancelled) return;
        const head = result.isGitRepository && !result.binary ? result.content : null;
        headRef.current = { uri, content: head };
        applyBlocks(uri, head);
      } catch {
        if (cancelled) return;
        headRef.current = { uri, content: null };
        applyBlocks(uri, null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, uri, relativePath, ignored, headRevision, applyBlocks]);

  // Обновляем базовую версию HEAD при возврате фокуса на окно
  // (могли переключить ветку или сделать коммит).
  useEffect(() => {
    const onFocus = () => setHeadRevision((value) => value + 1);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  // Пересчитываем изменения при наборе текста в активном буфере и при открытии модели.
  useEffect(() => {
    if (!uri) return;
    let timer: number | null = null;
    const offChange = editorModelService.onDidChangeContent((event) => {
      if (event.uri !== uri) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        const head = headRef.current?.uri === uri ? headRef.current.content : null;
        applyBlocks(uri, head);
      }, RECOMPUTE_DEBOUNCE_MS);
    });
    const offOpen = editorModelService.onDidOpenModel(({ meta }) => {
      if (meta.uri !== uri) return;
      if (headRef.current?.uri !== uri) return;
      applyBlocks(uri, headRef.current.content);
    });
    return () => {
      offChange();
      offOpen();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [uri, applyBlocks]);

  // Применяем декорации git-изменений к модели активного файла.
  useEffect(() => {
    const decorationMap = decorationIdsRef.current;
    for (const [modelUri, ids] of Array.from(decorationMap.entries())) {
      if (modelUri === uri) continue;
      const model = editorModelService.getModel(modelUri);
      if (model) {
        try {
          model.deltaDecorations(ids, []);
        } catch {
          // модель могла быть освобождена
        }
      }
      decorationMap.delete(modelUri);
    }
    if (!uri || changes.uri !== uri) return;
    if (!headRef.current || headRef.current.uri !== uri) return;
    const model = editorModelService.getModel(uri);
    if (!model) return;
    const previous = decorationMap.get(uri) ?? [];
    try {
      const decorations = buildGitDecorations(model, changes.blocks);
      const ids = model.deltaDecorations(previous, decorations);
      decorationMap.set(uri, ids);
    } catch {
      // декорации не должны ломать редактор
    }
  }, [uri, changes]);

  // Убираем декорации при закрытии модели или размонтировании потребителя.
  useEffect(() => {
    const offClose = editorModelService.onDidCloseModel((closedUri) => {
      decorationIdsRef.current.delete(closedUri);
    });
    return () => {
      offClose();
      const decorationMap = decorationIdsRef.current;
      for (const [modelUri, ids] of Array.from(decorationMap.entries())) {
        const model = editorModelService.getModel(modelUri);
        if (model) {
          try {
            model.deltaDecorations(ids, []);
          } catch {
            // модель могла быть освобождена
          }
        }
      }
      decorationMap.clear();
    };
  }, []);

  return {
    blocks: changes.uri === uri ? changes.blocks : [],
    navigateChange,
  };
}
