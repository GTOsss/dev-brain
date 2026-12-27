import { monaco } from '../monaco/setup';
import { detectLanguage } from '@ai-ide/language-core';
import type { LanguageDto, LanguageRegistrySnapshot } from '@ai-ide/language-core';
import { api, ApiError, getToken } from '@/shared/api/client';
import type { ProjectFileContent } from '@/shared/types';
import { joinProjectPath } from '@/modules/projects/utils';
import { useProjectsStore } from '@/modules/projects/store';
import { useFileTreeStore } from '@/modules/projects/fileTreeStore';
import { editorModelService } from '../monaco/modelService';
import { useEditorStore, type EditorConflict, type EditorTab } from '../store';
import { useProblemsStore } from '../problems/store';
import { useLanguageRegistryStore } from '../languages/languageRegistryStore';

interface ReloadEvent {
  phase: 'before' | 'after';
  uri: string;
  relativePath: string;
}

const reloadListeners = new Set<(event: ReloadEvent) => void>();

export function onEditorReload(listener: (event: ReloadEvent) => void) {
  reloadListeners.add(listener);
  return () => reloadListeners.delete(listener);
}

function emitReload(event: ReloadEvent) {
  for (const listener of reloadListeners) {
    try {
      listener(event);
    } catch {
      // слушатель не должен ломать перезагрузку
    }
  }
}

function uriFor(projectPath: string, relativePath: string) {
  const full = joinProjectPath(projectPath, relativePath);
  return { full, uri: monaco.Uri.file(full).toString() };
}

function relativeFromUri(projectPath: string, uri: string): string | null {
  try {
    const fsPath = monaco.Uri.parse(uri).fsPath.replace(/\\/g, '/');
    const root = projectPath.replace(/\\/g, '/').replace(/\/$/, '');
    if (fsPath.toLowerCase().startsWith(`${root.toLowerCase()}/`)) {
      return fsPath.slice(root.length + 1);
    }
    return null;
  } catch {
    return null;
  }
}

export function detectLanguageIdForFile(
  snapshot: LanguageRegistrySnapshot | null,
  fullPath: string,
  firstLine?: string,
): string {
  if (!snapshot) return 'plaintext';
  const detected = detectLanguage(snapshot, {
    path: fullPath,
    firstLine,
    settings: snapshot.settings,
  });
  return detected.languageId ?? 'plaintext';
}

class DocumentService {
  private readonly opening = new Map<string, Promise<string | null>>();

  async openFile(
    projectId: string,
    projectPath: string,
    relativePath: string,
    options: { activate?: boolean; quiet?: boolean } = {},
  ): Promise<string | null> {
    const { full, uri } = uriFor(projectPath, relativePath);
    if (editorModelService.has(uri)) {
      const meta = editorModelService.getMeta(uri);
      const snapshot = useLanguageRegistryStore.getState().snapshot;
      if (meta && snapshot) {
        const languageId = meta.binary ? 'plaintext' : detectLanguageIdForFile(snapshot, full);
        if (languageId !== meta.languageId) editorModelService.setLanguage(uri, languageId);
      }
      if (options.activate !== false) {
        useEditorStore.getState().setActive(uri);
      }
      return uri;
    }
    if (this.opening.has(uri)) return this.opening.get(uri) ?? null;

    const task = (async (): Promise<string | null> => {
      if (!options.quiet) useEditorStore.getState().setLoading(relativePath, true);
      try {
        const data = await api<ProjectFileContent>(
          `/projects/${projectId}/file?path=${encodeURIComponent(relativePath)}`,
        );
        const snapshot = useLanguageRegistryStore.getState().snapshot;
        const firstLine = data.content ? data.content.split(/\r?\n/, 1)[0] : undefined;
        const languageId = data.binary
          ? 'plaintext'
          : detectLanguageIdForFile(snapshot, full, firstLine);
        editorModelService.createOrReplaceModel({
          projectId,
          relativePath,
          fullPath: full,
          uri,
          content: data.content ?? '',
          languageId,
          mtimeMs: data.mtimeMs,
          size: data.size,
          binary: data.binary,
          truncated: data.truncated,
        });
        if (!data.truncated && !data.binary) {
          useEditorStore.getState().setDirty(uri, false);
        }
        useEditorStore.getState().setError(uri, null);
        const tab: EditorTab = { uri, relativePath, name: data.name };
        useEditorStore.getState().addTab(tab, options.activate !== false);
        return uri;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Не удалось открыть файл';
        useEditorStore.getState().setError(uri, message);
        return null;
      } finally {
        useEditorStore.getState().setLoading(relativePath, false);
      }
    })();
    this.opening.set(uri, task);
    try {
      return await task;
    } finally {
      this.opening.delete(uri);
    }
  }

  async closeTab(uri: string): Promise<void> {
    const state = useEditorStore.getState();
    const tab = state.tabs.find((item) => item.uri === uri);
    if (!tab) return;
    if (editorModelService.isDirty(uri)) {
      const confirmed =
        typeof window !== 'undefined'
          ? window.confirm(`Файл «${tab.name}» изменён. Закрыть без сохранения?`)
          : true;
      if (!confirmed) return;
    }
    const nextTab = state.closeTab(uri);
    editorModelService.disposeModel(uri);
    useProblemsStore.getState().clearUri(uri);
    if (nextTab) {
      useFileTreeStore.getState().openFile(nextTab.relativePath);
    } else {
      useFileTreeStore.getState().closeFile();
    }
  }

  async saveUri(
    projectId: string,
    uri: string,
    options: { force?: boolean; create?: boolean } = {},
  ): Promise<{ ok: boolean; conflict?: boolean; error?: string }> {
    const meta = editorModelService.getMeta(uri);
    const model = editorModelService.getModel(uri);
    if (!meta || !model) return { ok: false, error: 'Модель не найдена' };
    if (meta.binary || meta.truncated) {
      return { ok: false, error: 'Файл открыт только для чтения' };
    }
    if (!options.force && !editorModelService.isDirty(uri)) {
      return { ok: true };
    }
    try {
      const result = await api<{ ok: boolean; mtimeMs: number; size: number }>(
        `/projects/${projectId}/file`,
        {
          method: 'PUT',
          body: JSON.stringify({
            path: meta.relativePath,
            content: model.getValue(),
            baseMtimeMs: meta.mtimeMs,
            force: Boolean(options.force),
            create: options.create,
          }),
        },
      );
      editorModelService.markSaved(uri, result.mtimeMs, result.size);
      useEditorStore.getState().clearConflict(uri);
      useEditorStore.getState().setError(uri, null);
      void useFileTreeStore.getState().refreshGitStatus();
      return { ok: true };
    } catch (error) {
      if (error instanceof ApiError && error.data?.code === 'FILE_CONFLICT') {
        const conflict: EditorConflict = {
          uri,
          relativePath: meta.relativePath,
          kind: 'modified',
          message: error.data.message || 'Файл изменён на диске',
          currentMtimeMs: error.data.currentMtimeMs,
          currentSize: error.data.currentSize,
          currentContent: error.data.currentContent,
          truncated: error.data.truncated,
        };
        useEditorStore.getState().setConflict(conflict);
        return { ok: false, conflict: true };
      }
      const message = error instanceof Error ? error.message : 'Не удалось сохранить файл';
      useEditorStore.getState().setError(uri, message);
      return { ok: false, error: message };
    }
  }

  async saveActive(force = false): Promise<boolean> {
    const { activeUri, currentProjectId, conflicts } = useEditorStore.getState();
    if (!activeUri || !currentProjectId) return false;
    if (conflicts[activeUri] && !force) {
      // Пока конфликт не разрешён, обычное сохранение не перезаписывает диск.
      return false;
    }
    const result = await this.saveUri(currentProjectId, activeUri, { force });
    if (result.ok) {
      useEditorStore.getState().setStatusMessage('Файл сохранён');
      window.setTimeout(() => {
        if (useEditorStore.getState().statusMessage === 'Файл сохранён') {
          useEditorStore.getState().setStatusMessage(null);
        }
      }, 1800);
    }
    return result.ok;
  }

  async saveAll(force = false): Promise<void> {
    const { tabs, currentProjectId, conflicts } = useEditorStore.getState();
    if (!currentProjectId) return;
    for (const tab of tabs) {
      if (!editorModelService.isDirty(tab.uri)) continue;
      if (conflicts[tab.uri] && !force) continue;
      await this.saveUri(currentProjectId, tab.uri, { force });
    }
    void useFileTreeStore.getState().refreshGitStatus();
  }

  private async fetchFile(projectId: string, relativePath: string): Promise<ProjectFileContent> {
    return api<ProjectFileContent>(
      `/projects/${projectId}/file?path=${encodeURIComponent(relativePath)}`,
    );
  }

  private applyReload(uri: string, relativePath: string, data: ProjectFileContent, markSaved = true) {
    const meta = editorModelService.getMeta(uri);
    if (!meta) return;
    const content = data.content ?? '';
    emitReload({ phase: 'before', uri, relativePath });
    try {
      editorModelService.replaceContentPreservingUndo(uri, content, markSaved);
      editorModelService.updateMeta(uri, {
        mtimeMs: data.mtimeMs,
        size: data.size,
        truncated: data.truncated,
      });
      if (markSaved) editorModelService.markSaved(uri, data.mtimeMs, data.size);
    } finally {
      emitReload({ phase: 'after', uri, relativePath });
    }
  }

  async reloadFromDisk(projectId: string, uri: string): Promise<boolean> {
    const meta = editorModelService.getMeta(uri);
    if (!meta) return false;
    try {
      const data = await this.fetchFile(projectId, meta.relativePath);
      if (data.binary) {
        useEditorStore.getState().setError(uri, 'Файл стал бинарным — переоткройте его');
        return false;
      }
      this.applyReload(uri, meta.relativePath, data, true);
      useEditorStore.getState().clearConflict(uri);
      useEditorStore.getState().setError(uri, null);
      return true;
    } catch (error) {
      useEditorStore
        .getState()
        .setError(uri, error instanceof Error ? error.message : 'Не удалось перечитать файл');
      return false;
    }
  }

  async overwriteConflict(projectId: string, uri: string): Promise<boolean> {
    const conflict = useEditorStore.getState().conflicts[uri];
    const result = await this.saveUri(projectId, uri, {
      force: true,
      create: conflict?.kind === 'deleted',
    });
    if (result.ok) {
      useEditorStore.getState().clearConflict(uri);
      useEditorStore.getState().setStatusMessage('Файл перезаписан на диске');
    }
    return result.ok;
  }

  async resolveConflictReload(projectId: string, uri: string): Promise<void> {
    const conflict = useEditorStore.getState().conflicts[uri];
    if (conflict?.kind === 'deleted') {
      // Файл удалён: показываем пустой буфер как перечитанный и снимаем конфликт.
      editorModelService.replaceContentPreservingUndo(uri, '', true);
      useEditorStore.getState().clearConflict(uri);
      return;
    }
    await this.reloadFromDisk(projectId, uri);
  }

  /** Обработка внешних изменений файлов, пришедших от файлового watcher-а сервера. */
  async handleExternalChanges(
    events: Array<{ uri: string; relativePath: string; type: number }>,
  ): Promise<void> {
    const projectId = useEditorStore.getState().currentProjectId;
    if (!projectId) return;
    const project = useProjectsStore.getState().projects.find((item) => item.id === projectId);
    if (!project) return;
    for (const event of events) {
      const uri = event.uri || uriFor(project.path, event.relativePath).uri;
      const meta = editorModelService.getMeta(uri);
      if (!meta) continue;
      if (meta.binary || meta.truncated) continue;
      if (event.type === 3) {
        if (editorModelService.isDirty(uri)) {
          useEditorStore.getState().setConflict({
            uri,
            relativePath: meta.relativePath,
            kind: 'deleted',
            message: 'Файл удалён на диске, а в редакторе есть несохранённые изменения',
          });
        } else {
          useEditorStore.getState().setConflict({
            uri,
            relativePath: meta.relativePath,
            kind: 'deleted',
            message: 'Файл удалён на диске',
          });
        }
        continue;
      }
      let data: ProjectFileContent;
      try {
        data = await this.fetchFile(projectId, meta.relativePath);
      } catch {
        useEditorStore.getState().setConflict({
          uri,
          relativePath: meta.relativePath,
          kind: 'deleted',
          message: 'Файл больше недоступен на диске',
        });
        continue;
      }
      if (data.binary) {
        useEditorStore.getState().setConflict({
          uri,
          relativePath: meta.relativePath,
          kind: 'modified',
          message: 'Файл на диске изменён (бинарный)',
          currentSize: data.size,
          currentMtimeMs: data.mtimeMs,
        });
        continue;
      }
      const model = editorModelService.getModel(uri);
      if (!model) continue;
      if (editorModelService.isDirty(uri)) {
        if (model.getValue() === (data.content ?? '')) {
          // Диск совпадает с буфером — конфликта нет.
          editorModelService.updateMeta(uri, { mtimeMs: data.mtimeMs, size: data.size });
          continue;
        }
        useEditorStore.getState().setConflict({
          uri,
          relativePath: meta.relativePath,
          kind: 'modified',
          message: 'Файл изменён на диске, есть несохранённые изменения',
          currentMtimeMs: data.mtimeMs,
          currentSize: data.size,
          currentContent: data.content,
          truncated: data.truncated,
        });
        continue;
      }
      // Чистый буфер — тихо перечитываем и сохраняем позицию курсора.
      if (model.getValue() !== (data.content ?? '')) {
        this.applyReload(uri, meta.relativePath, data, true);
      } else {
        editorModelService.updateMeta(uri, { mtimeMs: data.mtimeMs, size: data.size });
        editorModelService.markSaved(uri, data.mtimeMs, data.size);
      }
      useEditorStore.getState().clearConflict(uri);
    }
  }

  /** Сбрасывает модели и вкладки при смене проекта (перед началом нового проекта). */
  resetForProject(projectId: string | null) {
    const state = useEditorStore.getState();
    if (state.currentProjectId === projectId) return;
    editorModelService.disposeAll();
    useProblemsStore.getState().clearAll();
    state.resetProjectState();
    state.setProjectId(projectId);
  }
}

export const documentService = new DocumentService();

export async function openDetectedRelativeFile(
  projectId: string,
  relativePath: string,
  activate = true,
): Promise<string | null> {
  const project = useProjectsStore.getState().projects.find((item) => item.id === projectId);
  if (!project) return null;
  return documentService.openFile(projectId, project.path, relativePath, { activate });
}

export { relativeFromUri };
