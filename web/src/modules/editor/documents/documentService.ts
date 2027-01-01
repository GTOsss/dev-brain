import { monaco } from '../monaco/setup';
import { detectLanguage } from '@dev-brain/language-core';
import type { LanguageRegistrySnapshot } from '@dev-brain/language-core';
import { api, ApiError } from '@/shared/api/client';
import type { ProjectFileContent } from '@/shared/types';
import { joinProjectPath } from '@/modules/projects/utils';
import { useProjectsStore } from '@/modules/projects/store';
import { useFileTreeStore } from '@/modules/projects/fileTreeStore';
import { editorModelService } from '../monaco/modelService';
import { editorViewStates } from '../monaco/viewStates';
import { useEditorStore, type EditorConflict, type EditorTab } from '../store';
import { useProblemsStore } from '../problems/store';
import { useLanguageRegistryStore } from '../languages/languageRegistryStore';
import { removeFileDraft, readFileDraft, writeFileDraft } from './draftStore';
import { requestCloseUnsavedConfirm } from './closeUnsavedConfirmStore';

interface OpenFileOptions {
  activate?: boolean;
  quiet?: boolean;
  /** Не создавать вкладку редактора (например, редактирование исходника в разделе спецификации). */
  addTab?: boolean;
  /** Заголовок вкладки, отличный от имени файла (например, title задачи из frontmatter). */
  displayName?: string;
}

/** Заголовок задачи из YAML frontmatter (`title: ...`) для имени вкладки. */
function extractFrontmatterTitle(content: string): string | null {
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines[0]?.trim() !== '---') return null;
  for (let index = 1; index < Math.min(lines.length, 40); index += 1) {
    const line = lines[index];
    if (line.trim() === '---') break;
    const match = /^title:\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[1].trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      const quote = value[0];
      value = value.slice(1, -1).replace(quote === "'" ? /''/g : /\\"/g, quote);
    }
    return value.trim() || null;
  }
  return null;
}

function isTaskFilePath(relativePath: string): boolean {
  return /^\.task-manager\/[^/]+\.md$/i.test(relativePath);
}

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

/** Задержка автосохранения после последнего нажатия клавиши (как idle-save в WebStorm). */
const AUTO_SAVE_IDLE_MS = 700;
/** Максимальная задержка при непрерывном наборе текста. */
const AUTO_SAVE_MAX_WAIT_MS = 2600;
/** Как часто обновлять локальный черновик (восстановление после F5/закрытия). */
const DRAFT_WRITE_THROTTLE_MS = 200;

type SaveResult = { ok: boolean; conflict?: boolean; error?: string };

function isDocumentVisible() {
  return typeof document === 'undefined' || document.visibilityState === 'visible';
}

class DocumentService {
  private readonly opening = new Map<string, Promise<string | null>>();
  private readonly saveQueue = new Map<string, Promise<unknown>>();
  private readonly autoSaveTimers = new Map<
    string,
    { idle: number | null; max: number | null }
  >();
  private readonly draftTimers = new Map<string, number>();
  private readonly lastDraftWriteAt = new Map<string, number>();
  private autoSaveStop: (() => void) | null = null;

  /**
   * Запускает автосохранение в стиле WebStorm:
   * — буфер пишется на диск после короткой паузы в наборе (idle save), а не на каждый чих;
   * — при непрерывном наборе сохраняется не реже MAX_WAIT;
   * — при потере фокуса/скрытии вкладки/закрытии страницы черновики сбрасываются синхронно,
   *   а отложенные сохранения инициируются немедленно.
   */
  startAutoSave(): () => void {
    if (this.autoSaveStop) return this.autoSaveStop;
    const offContent = editorModelService.onDidChangeContent((event) => {
      this.handleModelContentChange(event.uri);
    });
    const flushDraftsAndSaves = () => {
      this.persistAllDraftsSync();
      this.flushPendingAutoSaves();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushDraftsAndSaves();
    };
    const onBeforeUnload = () => {
      this.persistAllDraftsSync();
      this.flushPendingAutoSaves();
    };
    window.addEventListener('blur', flushDraftsAndSaves);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onBeforeUnload);
    window.addEventListener('beforeunload', onBeforeUnload);

    const stop = () => {
      offContent();
      window.removeEventListener('blur', flushDraftsAndSaves);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onBeforeUnload);
      window.removeEventListener('beforeunload', onBeforeUnload);
      this.clearAllAutoSaveTimers();
      this.autoSaveStop = null;
    };
    this.autoSaveStop = stop;
    return stop;
  }

  private handleModelContentChange(uri: string) {
    const meta = editorModelService.getMeta(uri);
    const model = editorModelService.getModel(uri);
    if (!meta || !model || meta.binary || meta.truncated) return;

    if (editorModelService.isDirty(uri)) {
      this.scheduleDraftWrite(uri);
      this.scheduleAutoSave(uri);
    } else {
      this.clearDraftTimer(uri);
      removeFileDraft(meta.projectId, meta.relativePath);
      this.clearAutoSaveTimers(uri);
    }
  }

  /* ------------------------------- черновики ------------------------------- */

  private clearDraftTimer(uri: string) {
    const timer = this.draftTimers.get(uri);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      this.draftTimers.delete(uri);
    }
  }

  private writeDraftForUri(uri: string) {
    const meta = editorModelService.getMeta(uri);
    const model = editorModelService.getModel(uri);
    if (!meta || !model) return;
    if (meta.binary || meta.truncated) return;
    if (!editorModelService.isDirty(uri)) {
      removeFileDraft(meta.projectId, meta.relativePath);
      return;
    }
    writeFileDraft(meta.projectId, meta.relativePath, model.getValue(), meta.mtimeMs);
    this.lastDraftWriteAt.set(uri, Date.now());
  }

  private scheduleDraftWrite(uri: string) {
    const now = Date.now();
    const last = this.lastDraftWriteAt.get(uri) ?? 0;
    const elapsed = now - last;
    if (elapsed >= DRAFT_WRITE_THROTTLE_MS) {
      this.clearDraftTimer(uri);
      this.writeDraftForUri(uri);
      return;
    }
    if (this.draftTimers.has(uri)) return;
    const timer = window.setTimeout(() => {
      this.draftTimers.delete(uri);
      this.writeDraftForUri(uri);
    }, Math.max(10, DRAFT_WRITE_THROTTLE_MS - elapsed));
    this.draftTimers.set(uri, timer);
  }

  private persistAllDraftsSync() {
    for (const meta of editorModelService.listMetas()) {
      if (meta.binary || meta.truncated) continue;
      if (!editorModelService.isDirty(meta.uri)) continue;
      const model = editorModelService.getModel(meta.uri);
      if (!model) continue;
      writeFileDraft(meta.projectId, meta.relativePath, model.getValue(), meta.mtimeMs);
    }
  }

  /* ------------------------------ автосохранение ------------------------------ */

  private clearAutoSaveTimers(uri: string) {
    const timers = this.autoSaveTimers.get(uri);
    if (!timers) return;
    if (timers.idle !== null) window.clearTimeout(timers.idle);
    if (timers.max !== null) window.clearTimeout(timers.max);
    this.autoSaveTimers.delete(uri);
  }

  private clearAllAutoSaveTimers() {
    for (const uri of Array.from(this.autoSaveTimers.keys())) {
      this.clearAutoSaveTimers(uri);
    }
  }

  private scheduleAutoSave(uri: string) {
    const existing = this.autoSaveTimers.get(uri) ?? { idle: null, max: null };
    if (existing.idle !== null) window.clearTimeout(existing.idle);
    existing.idle = window.setTimeout(() => {
      existing.idle = null;
      this.triggerAutoSave(uri);
    }, AUTO_SAVE_IDLE_MS);
    if (existing.max === null) {
      existing.max = window.setTimeout(() => {
        existing.max = null;
        this.triggerAutoSave(uri);
      }, AUTO_SAVE_MAX_WAIT_MS);
    }
    this.autoSaveTimers.set(uri, existing);
  }

  private triggerAutoSave(uri: string) {
    this.clearAutoSaveTimers(uri);
    const meta = editorModelService.getMeta(uri);
    const model = editorModelService.getModel(uri);
    if (!meta || !model || meta.binary || meta.truncated) return;
    if (!editorModelService.isDirty(uri)) {
      removeFileDraft(meta.projectId, meta.relativePath);
      return;
    }
    if (useEditorStore.getState().conflicts[uri]) return;
    if (this.saveQueue.has(uri)) return;
    void this.saveUri(meta.projectId, uri).then((result) => {
      if (result.ok) return;
      // Ошибку/конфликт не скрываем: конфликт покажет баннер, ошибка — баннер ошибки.
      if (result.conflict) return;
      const currentMeta = editorModelService.getMeta(uri);
      if (currentMeta && isDocumentVisible() && editorModelService.isDirty(uri)) {
        this.scheduleAutoSave(uri);
      }
    });
  }

  private flushPendingAutoSaves() {
    const uris = new Set<string>(this.autoSaveTimers.keys());
    for (const meta of editorModelService.listMetas()) {
      if (meta.binary || meta.truncated) continue;
      if (editorModelService.isDirty(meta.uri)) uris.add(meta.uri);
    }
    for (const uri of uris) {
      this.clearAutoSaveTimers(uri);
      this.persistDraftSync(uri);
      this.triggerAutoSave(uri);
    }
  }

  private persistDraftSync(uri: string) {
    const meta = editorModelService.getMeta(uri);
    const model = editorModelService.getModel(uri);
    if (!meta || !model || meta.binary || meta.truncated) return;
    if (!editorModelService.isDirty(uri)) return;
    writeFileDraft(meta.projectId, meta.relativePath, model.getValue(), meta.mtimeMs);
  }

  private enqueueSave<T>(uri: string, task: () => Promise<T>): Promise<T> {
    const previous = this.saveQueue.get(uri) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    this.saveQueue.set(uri, next);
    const cleanup = () => {
      if (this.saveQueue.get(uri) === next) {
        this.saveQueue.delete(uri);
      }
    };
    void next.then(cleanup, cleanup);
    return next;
  }

  private async waitForPendingSave(uri: string): Promise<void> {
    const pending = this.saveQueue.get(uri);
    if (pending) {
      await pending.catch(() => undefined);
    }
  }

  /* --------------------------------- открытие --------------------------------- */

  async openFile(
    projectId: string,
    projectPath: string,
    relativePath: string,
    options: OpenFileOptions = {},
  ): Promise<string | null> {
    const { full, uri } = uriFor(projectPath, relativePath);
    if (editorModelService.has(uri)) {
      const meta = editorModelService.getMeta(uri);
      const snapshot = useLanguageRegistryStore.getState().snapshot;
      if (meta && snapshot) {
        const languageId = meta.binary ? 'plaintext' : detectLanguageIdForFile(snapshot, full);
        if (languageId !== meta.languageId) editorModelService.setLanguage(uri, languageId);
      }
      if (options.addTab !== false) {
        const state = useEditorStore.getState();
        const existingTab = state.tabs.find((tab) => tab.uri === uri);
        const model = editorModelService.getModel(uri);
        const fallbackName =
          meta?.name ??
          (relativePath.split('/').pop() || relativePath);
        const tabName =
          options.displayName ??
          (isTaskFilePath(relativePath) && model
            ? extractFrontmatterTitle(model.getValue()) ?? fallbackName
            : fallbackName);
        if (!existingTab) {
          state.addTab({ uri, relativePath, name: tabName }, options.activate !== false);
        } else {
          if (tabName !== existingTab.name) {
            state.setTabName(uri, tabName);
          }
          if (options.activate !== false) state.setActive(uri);
        }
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
        const draft =
          !data.binary && !data.truncated
            ? readFileDraft(projectId, relativePath)
            : null;
        const restoredDraft = Boolean(draft && draft.content !== (data.content ?? ''));
        const content = restoredDraft ? draft!.content : (data.content ?? '');
        const firstLine = content ? content.split(/\r?\n/, 1)[0] : undefined;
        const languageId = data.binary
          ? 'plaintext'
          : detectLanguageIdForFile(snapshot, full, firstLine);
        editorModelService.createOrReplaceModel({
          projectId,
          relativePath,
          fullPath: full,
          uri,
          content,
          languageId,
          mtimeMs:
            restoredDraft && draft && draft.baseMtimeMs > 0
              ? draft.baseMtimeMs
              : data.mtimeMs,
          size: data.size,
          binary: data.binary,
          truncated: data.truncated,
          markSaved: !restoredDraft,
        });
        if (!data.truncated && !data.binary) {
          if (restoredDraft) {
            editorModelService.markUnsaved(uri);
          } else {
            if (draft) removeFileDraft(projectId, relativePath);
            useEditorStore.getState().setDirty(uri, false);
          }
        }
        useEditorStore.getState().setError(uri, null);
        if (options.addTab !== false) {
          const tabName =
            options.displayName ??
            (isTaskFilePath(relativePath)
              ? extractFrontmatterTitle(content) ?? data.name
              : data.name);
          const tab: EditorTab = {
            uri,
            relativePath,
            name: tabName,
          };
          useEditorStore.getState().addTab(tab, options.activate !== false);
        }
        if (restoredDraft) {
          useEditorStore
            .getState()
            .setStatusMessage(`Восстановлены несохранённые изменения: ${data.name}`);
          this.scheduleDraftWrite(uri);
          this.scheduleAutoSave(uri);
        }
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

  /** Забыть черновик и отложенные сохранения файла (например, при закрытии с отбрасыванием правок). */
  discardDraft(uri: string) {
    const meta = editorModelService.getMeta(uri);
    if (meta) removeFileDraft(meta.projectId, meta.relativePath);
    this.clearDraftTimer(uri);
    this.clearAutoSaveTimers(uri);
    this.lastDraftWriteAt.delete(uri);
  }

  async closeTab(uri: string): Promise<void> {
    const state = useEditorStore.getState();
    const tab = state.tabs.find((item) => item.uri === uri);
    if (!tab) return;
    const meta = editorModelService.getMeta(uri);

    if (editorModelService.isDirty(uri)) {
      this.clearAutoSaveTimers(uri);
      const projectId = state.currentProjectId ?? meta?.projectId ?? null;
      if (projectId && !useEditorStore.getState().conflicts[uri]) {
        // В WebStorm закрытие вкладки не теряет изменения: сначала пробуем сохранить.
        await this.waitForPendingSave(uri);
        const result = await this.saveUri(projectId, uri);
        if (result.conflict) {
          // Конфликт уже показан баннером; спрашиваем пользователя ниже.
        }
      }
    }

    if (editorModelService.isDirty(uri)) {
      const confirmed = await requestCloseUnsavedConfirm(tab.name);
      if (!confirmed) {
        if (meta) this.scheduleAutoSave(uri);
        return;
      }
      if (meta) removeFileDraft(meta.projectId, meta.relativePath);
      this.clearDraftTimer(uri);
    }

    this.clearAutoSaveTimers(uri);
    this.clearDraftTimer(uri);
    const nextTab = useEditorStore.getState().closeTab(uri);
    editorModelService.disposeModel(uri);
    useProblemsStore.getState().clearUri(uri);
    if (nextTab) {
      useFileTreeStore.getState().openFile(nextTab.relativePath);
    } else {
      useFileTreeStore.getState().closeFile();
    }
  }

  /**
   * Закрывает модель файла, открытого без вкладки редактора (например, исходник
   * спецификации в разделе `Alt+3`). Несохранённые правки не теряются: сначала
   * пробуем сохранить файл (как `closeTab`); если сохранить не удалось или есть
   * конфликт, черновик остаётся, а модель не удаляется — повторное открытие
   * восстановит правки и конфликт.
   */
  async closeSpecDocument(
    projectId: string,
    projectPath: string,
    relativePath: string,
  ): Promise<void> {
    const { uri } = uriFor(projectPath, relativePath);
    if (!editorModelService.has(uri)) return;
    // Файл той же моделью может быть открыт обычной вкладкой общего редактора —
    // тогда закрытие вкладки в разделе спецификации модель не освобождает.
    if (useEditorStore.getState().tabs.some((tab) => tab.uri === uri)) return;
    const meta = editorModelService.getMeta(uri);
    if (!meta) return;
    if (editorModelService.isDirty(uri)) {
      this.clearAutoSaveTimers(uri);
      this.clearDraftTimer(uri);
      this.persistDraftSync(uri);
      if (!useEditorStore.getState().conflicts[uri]) {
        await this.waitForPendingSave(uri);
        await this.saveUri(meta.projectId || projectId, uri);
      }
      if (editorModelService.isDirty(uri)) return;
    }
    this.clearAutoSaveTimers(uri);
    this.clearDraftTimer(uri);
    removeFileDraft(meta.projectId, meta.relativePath);
    if (useEditorStore.getState().conflicts[uri]) {
      useEditorStore.getState().clearConflict(uri);
    }
    useEditorStore.getState().setError(uri, null);
    editorViewStates.delete(uri);
    editorModelService.disposeModel(uri);
    useProblemsStore.getState().clearUri(uri);
  }

  /**
   * Обновляет открытые вкладки, модели и черновики после переименования файла или папки.
   * Вызывается после успешной операции rename на сервере и до обновления состояния дерева.
   */
  async renamePath(oldRelativePath: string, newRelativePath: string): Promise<void> {
    if (!oldRelativePath || !newRelativePath || oldRelativePath === newRelativePath) return;
    const projectId = useEditorStore.getState().currentProjectId;
    if (!projectId) return;
    const project = useProjectsStore.getState().projects.find((item) => item.id === projectId);
    if (!project) return;

    const isAffected = (relativePath: string) =>
      relativePath === oldRelativePath || relativePath.startsWith(`${oldRelativePath}/`);
    const affectedTabs = useEditorStore
      .getState()
      .tabs.filter((tab) => isAffected(tab.relativePath));

    for (const tab of affectedTabs) {
      await this.waitForPendingSave(tab.uri);
      const meta = editorModelService.getMeta(tab.uri);
      const model = editorModelService.getModel(tab.uri);
      if (!meta || !model) continue;

      const suffix = tab.relativePath.slice(oldRelativePath.length);
      const nextRelative = newRelativePath + suffix;
      const nextFull = joinProjectPath(project.path, nextRelative);
      const nextUri = uriFor(project.path, nextRelative).uri;
      const wasDirty = editorModelService.isDirty(tab.uri);
      const content = model.getValue();

      this.clearAutoSaveTimers(tab.uri);
      this.clearDraftTimer(tab.uri);

      const snapshot = useLanguageRegistryStore.getState().snapshot;
      const firstLine = content ? content.split(/\r?\n/, 1)[0] : undefined;
      const languageId = meta.binary
        ? 'plaintext'
        : detectLanguageIdForFile(snapshot, nextFull, firstLine);

      editorModelService.createOrReplaceModel({
        projectId: meta.projectId,
        relativePath: nextRelative,
        fullPath: nextFull,
        uri: nextUri,
        content,
        languageId,
        mtimeMs: meta.mtimeMs,
        size: meta.size,
        binary: meta.binary,
        truncated: meta.truncated,
        markSaved: !wasDirty,
      });
      if (wasDirty) editorModelService.markUnsaved(nextUri);

      removeFileDraft(meta.projectId, meta.relativePath);
      if (wasDirty && !meta.binary && !meta.truncated) {
        writeFileDraft(meta.projectId, nextRelative, content, meta.mtimeMs);
        this.scheduleAutoSave(nextUri);
      }

      const nextName = nextRelative.split('/').pop() || nextRelative;
      editorViewStates.rename(tab.uri, nextUri);
      useEditorStore.getState().replaceTabUri(tab.uri, nextUri, nextRelative, nextName);
      if (useEditorStore.getState().conflicts[nextUri]?.kind === 'deleted') {
        useEditorStore.getState().clearConflict(nextUri);
      }
      editorModelService.disposeModel(tab.uri);
      this.lastDraftWriteAt.delete(tab.uri);
    }
  }

  /**
   * Убирает вкладки, модели и черновики удалённых файлов (и файлов внутри удалённой папки).
   * Вызывается после успешной операции delete на сервере.
   */
  async deletePath(relativePath: string): Promise<void> {
    if (!relativePath) return;
    const isAffected = (value: string) =>
      value === relativePath || value.startsWith(`${relativePath}/`);
    const affectedTabs = useEditorStore
      .getState()
      .tabs.filter((tab) => isAffected(tab.relativePath));
    if (affectedTabs.length === 0) return;

    for (const tab of affectedTabs) {
      this.clearAutoSaveTimers(tab.uri);
      this.clearDraftTimer(tab.uri);
      this.lastDraftWriteAt.delete(tab.uri);
      const meta = editorModelService.getMeta(tab.uri);
      if (meta) removeFileDraft(meta.projectId, meta.relativePath);
      useEditorStore.getState().closeTab(tab.uri);
      editorModelService.disposeModel(tab.uri);
      editorViewStates.delete(tab.uri);
      useProblemsStore.getState().clearUri(tab.uri);
    }

    const activeUri = useEditorStore.getState().activeUri;
    const activeTab = useEditorStore.getState().tabs.find((tab) => tab.uri === activeUri);
    if (activeTab) {
      useFileTreeStore.getState().openFile(activeTab.relativePath);
    } else {
      useFileTreeStore.getState().closeFile();
    }
  }

  /* --------------------------------- сохранение --------------------------------- */

  async saveUri(
    projectId: string,
    uri: string,
    options: { force?: boolean; create?: boolean } = {},
  ): Promise<SaveResult> {
    return this.enqueueSave(uri, () => this.performSaveUri(projectId, uri, options));
  }

  private async performSaveUri(
    projectId: string,
    uri: string,
    options: { force?: boolean; create?: boolean } = {},
  ): Promise<SaveResult> {
    const meta = editorModelService.getMeta(uri);
    const model = editorModelService.getModel(uri);
    if (!meta || !model) return { ok: false, error: 'Модель не найдена' };
    if (meta.binary || meta.truncated) {
      return { ok: false, error: 'Файл открыт только для чтения' };
    }
    if (!options.force && !editorModelService.isDirty(uri)) {
      removeFileDraft(meta.projectId, meta.relativePath);
      return { ok: true };
    }
    const content = model.getValue();
    const altVersion = model.getAlternativeVersionId();
    try {
      const result = await api<{ ok: boolean; mtimeMs: number; size: number }>(
        `/projects/${projectId}/file`,
        {
          method: 'PUT',
          body: JSON.stringify({
            path: meta.relativePath,
            content,
            baseMtimeMs: meta.mtimeMs,
            force: Boolean(options.force),
            create: options.create,
          }),
        },
      );
      const currentMeta = editorModelService.getMeta(uri);
      if (!currentMeta) {
        return { ok: true };
      }
      editorModelService.markSaved(uri, result.mtimeMs, result.size, altVersion);
      useEditorStore.getState().clearConflict(uri);
      useEditorStore.getState().setError(uri, null);
      if (currentMeta.relativePath.startsWith('.task-manager/') && typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('dev-brain:task-saved', {
            detail: {
              projectId,
              path: currentMeta.relativePath,
              mtimeMs: result.mtimeMs,
            },
          }),
        );
      }

      const currentModel = editorModelService.getModel(uri);
      if (currentModel && editorModelService.isDirty(uri)) {
        // Пользователь продолжил печатать, пока шло сохранение — черновик актуален,
        // планируем следующее сохранение.
        this.writeDraftForUri(uri);
        this.scheduleAutoSave(uri);
      } else {
        removeFileDraft(currentMeta.projectId, currentMeta.relativePath);
        this.clearDraftTimer(uri);
        this.clearAutoSaveTimers(uri);
      }
      void useFileTreeStore.getState().refreshGitStatus();
      return { ok: true };
    } catch (error) {
      if (error instanceof ApiError && error.data?.code === 'FILE_CONFLICT') {
        const currentMeta = editorModelService.getMeta(uri) ?? meta;
        const conflict: EditorConflict = {
          uri,
          relativePath: currentMeta.relativePath,
          kind: 'modified',
          message: error.data.message || 'Файл изменён на диске',
          currentMtimeMs: error.data.currentMtimeMs,
          currentSize: error.data.currentSize,
          currentContent: error.data.currentContent,
          truncated: error.data.truncated,
        };
        useEditorStore.getState().setConflict(conflict);
        this.clearAutoSaveTimers(uri);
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

  async saveAll(force = false): Promise<number> {
    const { tabs, currentProjectId, conflicts } = useEditorStore.getState();
    if (!currentProjectId) return 0;
    let saved = 0;
    const uris = new Set<string>(tabs.map((tab) => tab.uri));
    for (const meta of editorModelService.listMetas()) {
      if (meta.projectId === currentProjectId) uris.add(meta.uri);
    }
    for (const uri of uris) {
      if (!editorModelService.isDirty(uri)) continue;
      if (conflicts[uri] && !force) continue;
      this.clearAutoSaveTimers(uri);
      const result = await this.saveUri(currentProjectId, uri, { force });
      if (result.ok) saved += 1;
    }
    void useFileTreeStore.getState().refreshGitStatus();
    return saved;
  }

  /** Явное сохранение всех изменённых буферов (Ctrl+S / перед пересборкой). */
  async saveAllImmediate(force = false): Promise<number> {
    return this.saveAll(force);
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
      if (markSaved) {
        editorModelService.markSaved(uri, data.mtimeMs, data.size);
        removeFileDraft(meta.projectId, meta.relativePath);
        this.clearDraftTimer(uri);
        this.clearAutoSaveTimers(uri);
      }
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
      const meta = editorModelService.getMeta(uri);
      if (meta) {
        removeFileDraft(meta.projectId, meta.relativePath);
        this.clearDraftTimer(uri);
        this.clearAutoSaveTimers(uri);
      }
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
      let meta = editorModelService.getMeta(uri);
      if (!meta) continue;
      if (meta.binary || meta.truncated) continue;

      // Если прямо сейчас идёт наше собственное сохранение — дожидаемся его,
      // чтобы событие watcher-а не приняли за внешнее изменение.
      await this.waitForPendingSave(uri);
      meta = editorModelService.getMeta(uri);
      if (!meta) continue;

      let data: ProjectFileContent | null = null;
      try {
        data = await this.fetchFile(projectId, meta.relativePath);
      } catch {
        data = null;
      }
      const metaAfterFetch = editorModelService.getMeta(uri);
      if (!metaAfterFetch) continue;

      if (!data) {
        // Файл реально удалён (или стал недоступен) на диске.
        this.clearAutoSaveTimers(uri);
        useEditorStore.getState().setConflict({
          uri,
          relativePath: metaAfterFetch.relativePath,
          kind: 'deleted',
          message: editorModelService.isDirty(uri)
            ? 'Файл удалён на диске, а в редакторе есть несохранённые изменения'
            : 'Файл удалён на диске',
        });
        continue;
      }

      // Диск не новее известного нам mtime — это эхо собственного сохранения
      // (или повторное событие). Не считаем его внешним конфликтом.
      if (data.mtimeMs <= metaAfterFetch.mtimeMs + 1) {
        if (data.mtimeMs !== metaAfterFetch.mtimeMs || data.size !== metaAfterFetch.size) {
          editorModelService.updateMeta(uri, { mtimeMs: data.mtimeMs, size: data.size });
        }
        continue;
      }

      if (data.binary) {
        useEditorStore.getState().setConflict({
          uri,
          relativePath: metaAfterFetch.relativePath,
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
          // Диск совпадает с буфером — конфликта нет, буфер считается сохранённым.
          editorModelService.markSaved(uri, data.mtimeMs, data.size);
          removeFileDraft(metaAfterFetch.projectId, metaAfterFetch.relativePath);
          this.clearDraftTimer(uri);
          this.clearAutoSaveTimers(uri);
          useEditorStore.getState().clearConflict(uri);
          continue;
        }
        this.clearAutoSaveTimers(uri);
        useEditorStore.getState().setConflict({
          uri,
          relativePath: metaAfterFetch.relativePath,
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
        this.applyReload(uri, metaAfterFetch.relativePath, data, true);
      } else {
        editorModelService.updateMeta(uri, { mtimeMs: data.mtimeMs, size: data.size });
        editorModelService.markSaved(uri, data.mtimeMs, data.size);
      }
      useEditorStore.getState().clearConflict(uri);
    }
  }

  /* ------------------------- синхронизация после rollback ------------------------- */

  private isRollbackPathAffected(relativePath: string, paths: string[]): boolean {
    return paths.some(
      (target) =>
        Boolean(target) &&
        (relativePath === target || relativePath.startsWith(`${target}/`)),
    );
  }

  /**
   * Перед откатом: отменяет таймеры автосохранения и дожидается уже идущих
   * сохранений затронутых файлов, чтобы запись из редактора не перезаписала
   * результат отката. Черновики не удаляются — при ошибке правки не теряются.
   */
  async prepareForRollback(projectId: string, paths: string[]): Promise<void> {
    for (const meta of editorModelService.listMetas()) {
      if (meta.projectId !== projectId) continue;
      if (!this.isRollbackPathAffected(meta.relativePath, paths)) continue;
      const uri = meta.uri;
      this.clearAutoSaveTimers(uri);
      this.clearDraftTimer(uri);
      await this.waitForPendingSave(uri);
      if (editorModelService.getMeta(uri) && editorModelService.isDirty(uri)) {
        this.persistDraftSync(uri);
      }
    }
  }

  /** Если откат не удался — возобновляет автосохранение и черновики затронутых буферов. */
  restoreAutoSaveAfterFailedRollback(projectId: string, paths: string[]): void {
    for (const meta of editorModelService.listMetas()) {
      if (meta.projectId !== projectId) continue;
      if (!this.isRollbackPathAffected(meta.relativePath, paths)) continue;
      if (!editorModelService.isDirty(meta.uri)) continue;
      writeFileDraft(
        meta.projectId,
        meta.relativePath,
        editorModelService.getModel(meta.uri)?.getValue() ?? '',
        meta.mtimeMs,
      );
      if (!useEditorStore.getState().conflicts[meta.uri]) {
        this.scheduleAutoSave(meta.uri);
      }
    }
  }

  /**
   * После успешного отката: перечитывает открытые модели из рабочей копии
   * (сохраняя позицию/undo), а для удалённых с диска новых файлов закрывает
   * вкладки и освобождает модели. Никогда не бросает наружу.
   */
  async syncAfterRollback(
    projectId: string,
    paths: string[],
    rolledBackPaths: string[] = [],
  ): Promise<void> {
    const targetPaths = [...paths, ...rolledBackPaths];
    let closedAnyTab = false;
    for (const meta of editorModelService.listMetas()) {
      if (meta.projectId !== projectId) continue;
      if (!this.isRollbackPathAffected(meta.relativePath, targetPaths)) continue;
      const uri = meta.uri;
      const model = editorModelService.getModel(uri);
      if (!model) continue;
      const tab =
        useEditorStore.getState().tabs.find((item) => item.uri === uri) ?? null;
      this.clearAutoSaveTimers(uri);
      this.clearDraftTimer(uri);
      this.lastDraftWriteAt.delete(uri);
      removeFileDraft(projectId, meta.relativePath);
      try {
        const data = await this.fetchFile(projectId, meta.relativePath);
        if (data.binary || meta.binary || meta.truncated) {
          editorModelService.updateMeta(uri, { mtimeMs: data.mtimeMs, size: data.size });
          editorModelService.markSaved(uri, data.mtimeMs, data.size);
        } else {
          this.applyReload(uri, meta.relativePath, data, true);
        }
        useEditorStore.getState().clearConflict(uri);
        useEditorStore.getState().setError(uri, null);
      } catch {
        // Новый/неотслеживаемый файл удалён с диска при откате.
        if (tab) {
          useEditorStore.getState().closeTab(uri);
          closedAnyTab = true;
        }
        editorModelService.disposeModel(uri);
        editorViewStates.delete(uri);
        useProblemsStore.getState().clearUri(uri);
        useEditorStore.getState().clearConflict(uri);
        useEditorStore.getState().setError(uri, null);
      }
    }
    if (!closedAnyTab) return;
    if (useEditorStore.getState().currentProjectId !== projectId) return;
    const editor = useEditorStore.getState();
    const activeTab = editor.tabs.find((tab) => tab.uri === editor.activeUri);
    if (activeTab) useFileTreeStore.getState().openFile(activeTab.relativePath);
    else useFileTreeStore.getState().closeFile();
  }

  /** Сбрасывает модели и вкладки при смене проекта (перед началом нового проекта). */
  resetForProject(projectId: string | null) {
    const state = useEditorStore.getState();
    if (state.currentProjectId === projectId) return;
    // Сохраняем черновики всех несохранённых буферов, чтобы они не потерялись при смене проекта.
    this.persistAllDraftsSync();
    this.clearAllAutoSaveTimers();
    for (const timer of this.draftTimers.values()) window.clearTimeout(timer);
    this.draftTimers.clear();
    this.lastDraftWriteAt.clear();
    editorModelService.disposeAll();
    editorViewStates.clear();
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
