import { monaco } from '../monaco/setup';
import type * as Monaco from 'monaco-editor';
import { detectLanguage } from '@dev-brain/language-core';
import type { LanguageRegistrySnapshot } from '@dev-brain/language-core';
import { useProjectsStore } from '@/modules/projects/store';
import { useFileTreeStore } from '@/modules/projects/fileTreeStore';
import { editorModelService } from '../monaco/modelService';
import { documentService } from '../documents/documentService';
import { useEditorStore, readPersistedEditorState } from '../store';
import { useProblemsStore, severityToMonaco } from '../problems/store';
import { useLanguageRegistryStore } from './languageRegistryStore';
import { registerLanguageFeatures } from './languageFeatures';
import { projectSettingsCoordinator } from '@/modules/settings/projectSettingsCoordinator';
import { textMateClient } from './textmate';
import { LspClient, type LspConnectionState } from '../lsp/client';
import { setActiveLspClient } from '../lsp/context';
import {
  registerLspProvidersForLanguage,
  fireSemanticTokensChanged,
  fireInlayHintsChanged,
  fireCodeLensChanged,
} from '../lsp/providers';
import { applyWorkspaceEditClient, openLspUri } from '../lsp/applyEdit';

const MARKER_OWNER = 'dev-brain-lsp';

function toMonacoUri(uri: string): Monaco.Uri {
  return monaco.Uri.parse(uri);
}

class LanguageRuntimeCoordinator {
  private projectId: string | null = null;
  private projectPath: string | null = null;
  private lsp: LspClient | null = null;
  private unsubscribers: Array<() => void> = [];
  private epoch = 0;
  private openerRegistered = false;
  private refreshTimer: number | null = null;
  private reconnectTimer: number | null = null;

  getProjectId() {
    return this.projectId;
  }

  private registerEditorOpener() {
    if (this.openerRegistered) return;
    this.openerRegistered = true;
    try {
      monaco.editor.registerEditorOpener({
        openCodeEditor: (source, resource, selectionOrPosition) => {
          const uri = resource.toString();
          const projectId = this.projectId;
          const projectPath = this.projectPath;
          if (!projectId || !projectPath) return false;
          const project = useProjectsStore.getState().projects.find((item) => item.id === projectId);
          if (!project) return false;
          let relative: string | null = null;
          try {
            const fsPath = resource.fsPath.replace(/\\/g, '/');
            const root = project.path.replace(/\\/g, '/').replace(/\/$/, '');
            if (fsPath.toLowerCase().startsWith(`${root.toLowerCase()}/`)) {
              relative = fsPath.slice(root.length + 1);
            }
          } catch {
            relative = null;
          }
          if (!relative) return false;
          void documentService
            .openFile(projectId, project.path, relative, { activate: true })
            .then((opened) => {
              if (!opened) return;
              const model = editorModelService.getModel(opened);
              if (!model) return;
              // Редактор получит reveal через специальное событие (EditorArea подписан).
              window.dispatchEvent(
                new CustomEvent('dev-brain:reveal-location', {
                  detail: { uri: opened, selectionOrPosition },
                }),
              );
            });
          void source;
          void uri;
          return true;
        },
      });
    } catch (error) {
      console.warn('[languages] registerEditorOpener:', error);
    }
  }

  async setActiveProject(projectId: string | null) {
    const projectPath =
      useProjectsStore.getState().projects.find((item) => item.id === projectId)?.path ?? null;
    if (projectId === this.projectId && projectPath === this.projectPath) return;
    const epoch = ++this.epoch;
    await this.stopInternal();
    this.projectId = projectId;
    this.projectPath = projectPath;
    documentService.resetForProject(projectId);
    useLanguageRegistryStore.getState().reset();
    if (!projectId || !projectPath) return;

    this.registerEditorOpener();
    const snapshot = await useLanguageRegistryStore.getState().load(projectId);
    if (epoch !== this.epoch) return;
    if (!snapshot) {
      // Повторим загрузку реестра чуть позже (сервер мог быть ещё недоступен).
      window.setTimeout(() => {
        if (epoch === this.epoch) void this.refreshRegistry(false);
      }, 1500);
      return;
    }
    await this.applySnapshot(snapshot, epoch);
    this.attachModelSync();
    this.startLsp(projectId, projectPath, epoch);
    await this.restoreTabs(projectId, projectPath, epoch);
  }

  private async applySnapshot(snapshot: LanguageRegistrySnapshot, epoch: number) {
    try {
      await registerLanguageFeatures(snapshot, () => useLanguageRegistryStore.getState().snapshot);
    } catch (error) {
      console.warn('[languages] registerLanguageFeatures:', error);
    }
    if (epoch !== this.epoch) return;
    textMateClient.configure(snapshot);
    for (const language of snapshot.languages) {
      if (!language.enabled) continue;
      try {
        registerLspProvidersForLanguage(language, snapshot);
      } catch (error) {
        console.warn(`[languages] Провайдеры для ${language.id}:`, error);
      }
    }
  }

  private attachModelSync() {
    this.unsubscribers.push(
      editorModelService.onDidOpenModel(({ model, meta }) => {
        if (meta.binary || meta.truncated) return;
        if (this.lsp?.isConnected()) {
          this.lsp.didOpen({
            uri: model.uri.toString(),
            languageId: model.getLanguageId(),
            version: model.getVersionId(),
            text: model.getValue(),
          });
        }
        useEditorStore.getState().setDirty(meta.uri, editorModelService.isDirty(meta.uri));
      }),
    );
    this.unsubscribers.push(
      editorModelService.onDidChangeContent((event) => {
        const meta = editorModelService.getMeta(event.uri);
        if (!meta || meta.binary || meta.truncated) return;
        if (this.lsp?.isConnected()) {
          this.lsp.didChange(event.uri, event.version, event.contentChanges);
        }
      }),
    );
    this.unsubscribers.push(
      editorModelService.onDidCloseModel((uri) => {
        this.lsp?.didClose(uri);
        useProblemsStore.getState().clearUri(uri);
        const model = monaco.editor.getModel(toMonacoUri(uri));
        if (model) monaco.editor.setModelMarkers(model, MARKER_OWNER, []);
      }),
    );
    this.unsubscribers.push(
      editorModelService.onDidChangeDirty((uri, dirty) => {
        useEditorStore.getState().setDirty(uri, dirty);
      }),
    );
    for (const meta of editorModelService.listMetas()) {
      useEditorStore.getState().setDirty(meta.uri, editorModelService.isDirty(meta.uri));
    }
  }

  private startLsp(projectId: string, projectPath: string, epoch: number) {
    const project = useProjectsStore.getState().projects.find((item) => item.id === projectId);
    const rootUri = monaco.Uri.file(projectPath).toString();
    const client = new LspClient({
      getRootUri: () => rootUri,
      getProjectName: () => project?.name ?? 'workspace',
      onNotification: (method, params) => {
        if (epoch === this.epoch) void this.handleNotification(method, params, epoch);
      },
      onRequest: (method, params) => {
        if (epoch !== this.epoch) return null;
        return this.handleServerRequest(method, params);
      },
      onStateChange: (state) => {
        if (epoch !== this.epoch) return;
        useLanguageRegistryStore.getState().setLspState(state);
      },
      onConnected: () => {
        if (epoch !== this.epoch) return;
        this.reopenDocuments();
      },
    });
    this.lsp = client;
    setActiveLspClient(client);
    void client.connect(projectId).catch((error) => {
      console.warn('[languages] Не удалось подключиться к LSP-шлюзу:', error);
    });
  }

  private reopenDocuments() {
    if (!this.lsp?.isConnected()) return;
    for (const { model, meta } of editorModelService.listModels()) {
      if (meta.binary || meta.truncated) continue;
      this.lsp.didOpen({
        uri: model.uri.toString(),
        languageId: model.getLanguageId(),
        version: model.getVersionId(),
        text: model.getValue(),
      });
    }
  }

  private async restoreTabs(projectId: string, projectPath: string, epoch: number) {
    const persisted = readPersistedEditorState(projectId);
    const paths = persisted.tabs.slice(0, 30);
    let activeUri: string | null = null;
    let activePath: string | null = null;
    for (const relativePath of paths) {
      if (epoch !== this.epoch) return;
      const uri = await documentService.openFile(projectId, projectPath, relativePath, {
        activate: false,
        quiet: true,
      });
      if (uri) {
        if (relativePath === persisted.activeRelativePath) {
          activeUri = uri;
          activePath = relativePath;
        }
        if (!activeUri) {
          activeUri = uri;
          activePath = relativePath;
        }
      }
    }
    if (activeUri) {
      useEditorStore.getState().setActive(activeUri);
      if (activePath) useFileTreeStore.getState().openFile(activePath);
      return;
    }
    // Если сохранённых вкладок нет, но дерево проекта уже открыло файл — откроем его.
    const openedFromTree = useFileTreeStore.getState().openedFilePath;
    if (openedFromTree) {
      await documentService.openFile(projectId, projectPath, openedFromTree, { activate: true });
    }
  }

  private scheduleRegistryRefresh(epoch: number) {
    if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = null;
      if (epoch === this.epoch) void this.refreshRegistry(false);
    }, 350);
  }

  async refreshRegistry(reconnectLsp: boolean) {
    const projectId = this.projectId;
    const projectPath = this.projectPath;
    const epoch = this.epoch;
    if (!projectId || !projectPath) return;
    const previous = useLanguageRegistryStore.getState().snapshot;
    const snapshot = await useLanguageRegistryStore.getState().load(projectId);
    if (!snapshot || epoch !== this.epoch) return;
    const structureChanged =
      !previous ||
      previous.version !== snapshot.version ||
      previous.grammars.length !== snapshot.grammars.length ||
      previous.packs.length !== snapshot.packs.length;
    if (structureChanged) {
      await this.applySnapshot(snapshot, epoch);
    } else {
      // Статусная перезагрузка: конфигурации/грамматики не изменились,
      // но матрица возможностей могла расшириться — регистрируем недостающие провайдеры.
      for (const language of snapshot.languages) {
        if (!language.enabled) continue;
        try {
          registerLspProvidersForLanguage(language, snapshot);
        } catch (error) {
          console.warn(`[languages] Провайдеры для ${language.id}:`, error);
        }
      }
    }
    // Переопределяем языки открытых моделей по новому реестру.
    for (const meta of editorModelService.listMetas()) {
      if (meta.binary) continue;
      const model = editorModelService.getModel(meta.uri);
      if (!model) continue;
      const detected = detectLanguage(snapshot, {
        path: meta.fullPath,
        firstLine: model.getLineContent(1),
        settings: snapshot.settings,
      });
      const nextLanguage = detected.languageId ?? 'plaintext';
      if (nextLanguage !== meta.languageId) {
        editorModelService.setLanguage(meta.uri, nextLanguage);
      }
    }
    if (reconnectLsp) {
      this.lsp?.reconnectNow();
    }
  }

  private async handleNotification(method: string, params: any, epoch: number) {
    switch (method) {
      case 'textDocument/publishDiagnostics': {
        if (!params?.uri) return;
        const diagnostics = Array.isArray(params.diagnostics) ? params.diagnostics : [];
        useProblemsStore.getState().setDiagnostics(params.uri, diagnostics, params.version);
        this.applyDiagnosticMarkers(params.uri, diagnostics);
        return;
      }
      case 'dev-brain/languageStatus': {
        if (!params) return;
        const store = useLanguageRegistryStore.getState();
        store.updateProviderStatus(params);
        if (params.status === 'ready' || params.status === 'missing' || params.status === 'error') {
          this.scheduleRegistryRefresh(epoch);
        }
        return;
      }
      case 'dev-brain/registryChanged': {
        await this.refreshRegistry(true);
        return;
      }
      case 'dev-brain/fileChanged': {
        const changes = Array.isArray(params?.changes) ? params.changes : [];
        await documentService.handleExternalChanges(changes);
        return;
      }
      case 'dev-brain/settingsChanged': {
        if (!params?.projectId || !params?.settings) return;
        projectSettingsCoordinator.applyRemoteSettings(params.projectId, params.settings);
        return;
      }
      case 'window/showDocument': {
        if (params?.uri) {
          const selection = params.selection;
          let range: any;
          if (selection?.start && selection?.end) range = selection;
          else if (selection && typeof selection.line === 'number') {
            range = { start: selection, end: selection };
          }
          void openLspUri(params.uri, range);
        }
        return;
      }
      case 'window/showMessage': {
        if (params?.message) {
          useEditorStore.getState().setStatusMessage(String(params.message));
          window.setTimeout(() => {
            if (useEditorStore.getState().statusMessage === String(params.message)) {
              useEditorStore.getState().setStatusMessage(null);
            }
          }, 4000);
        }
        return;
      }
      case 'workspace/semanticTokens/refresh': {
        fireSemanticTokensChanged();
        return;
      }
      case 'workspace/inlayHint/refresh': {
        fireInlayHintsChanged();
        return;
      }
      case 'workspace/codeLens/refresh': {
        fireCodeLensChanged();
        return;
      }
      default:
        return;
    }
  }

  private applyDiagnosticMarkers(uri: string, diagnostics: any[]) {
    const model = monaco.editor.getModel(toMonacoUri(uri));
    if (!model) return;
    const markers: Monaco.editor.IMarkerData[] = diagnostics.map((diagnostic) => {
      const startLine = (diagnostic.range?.start?.line ?? 0) + 1;
      const startColumn = (diagnostic.range?.start?.character ?? 0) + 1;
      let endLine = (diagnostic.range?.end?.line ?? diagnostic.range?.start?.line ?? 0) + 1;
      let endColumn = (diagnostic.range?.end?.character ?? diagnostic.range?.start?.character ?? 0) + 1;
      if (endLine === startLine && endColumn === startColumn) endColumn = startColumn + 1;
      const code =
        diagnostic.code && typeof diagnostic.code === 'object'
          ? diagnostic.code.value ?? diagnostic.code
          : diagnostic.code;
      return {
        severity: severityToMonaco(diagnostic.severity),
        message: String(diagnostic.message ?? ''),
        code: code !== undefined && code !== null ? String(code) : undefined,
        source: diagnostic.source ?? 'language-server',
        startLineNumber: startLine,
        startColumn,
        endLineNumber: Math.max(startLine, endLine),
        endColumn: endLine === startLine ? Math.max(startColumn + 1, endColumn) : endColumn,
        tags: Array.isArray(diagnostic.tags)
          ? diagnostic.tags.map((tag: number) => (tag === 2 ? 2 : 1))
          : undefined,
      } as Monaco.editor.IMarkerData;
    });
    monaco.editor.setModelMarkers(model, MARKER_OWNER, markers);
  }

  private async handleServerRequest(method: string, params: any): Promise<any> {
    if (method === 'workspace/applyEdit') {
      if (!params?.edit) return { applied: false, failureReason: 'Пустой workspace edit' };
      return applyWorkspaceEditClient(params.edit, this.projectId ?? undefined);
    }
    if (method === 'window/showDocument') {
      if (params?.uri) {
        void openLspUri(params.uri);
        return { success: true };
      }
      return { success: false };
    }
    if (method === 'workspace/configuration') {
      return [];
    }
    return null;
  }

  /** Принудительная пересборка языковой сессии (Ctrl+S): переподключает шлюз и переоткрывает документы. */
  rebuildLanguageServices() {
    this.lsp?.reconnectNow();
  }

  private async stopInternal() {
    if (this.refreshTimer !== null) {
      window.clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    for (const unsubscribe of this.unsubscribers.splice(0)) {
      try {
        unsubscribe();
      } catch {
        // игнорируем
      }
    }
    const lsp = this.lsp;
    this.lsp = null;
    setActiveLspClient(null);
    if (lsp) lsp.disconnect();
    textMateClient.dispose();
  }

  async stop() {
    this.epoch += 1;
    this.projectId = null;
    this.projectPath = null;
    await this.stopInternal();
    documentService.resetForProject(null);
    useLanguageRegistryStore.getState().reset();
  }
}

export const languageRuntime = new LanguageRuntimeCoordinator();
