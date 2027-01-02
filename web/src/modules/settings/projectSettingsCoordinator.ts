import { api } from '@/shared/api/client';
import { validateProjectSettings } from '@dev-brain/language-core';
import type {
  EditorProjectSettings,
  ProjectSettings,
  WorkspaceProjectSettings,
  TasksProjectSettings,
  SpecProjectSettings,
  GitProjectSettings,
} from '@dev-brain/language-core';
import { useEditorStore, type EditorSettings } from '@/modules/editor/store';
import { useWorkspaceStore } from '@/modules/workspace/store';
import { useTasksStore } from '@/modules/tasks/store';
import { useSpecStore } from '@/modules/spec/store';
import { useGitCommitStore } from '@/modules/git/store';

type SectionKey = 'editor' | 'workspace' | 'tasks' | 'spec' | 'git';

interface ProjectSettingsResponse {
  raw?: ProjectSettings;
  effective?: ProjectSettings;
  ok?: boolean;
}

const LEGACY_EDITOR_KEYS = [
  'semanticHighlighting',
  'inlayHints',
  'formatOnSave',
  'codeActionsOnSave',
  'largeFileThreshold',
] as const;

const SAVE_DEBOUNCE_MS = 350;

function localEditorSection(): EditorProjectSettings {
  const settings = useEditorStore.getState().settings;
  return {
    theme: settings.theme,
    fontSize: settings.fontSize,
    lineHeight: settings.lineHeight,
    fontFamily: settings.fontFamily,
    tabSize: settings.tabSize,
    insertSpaces: settings.insertSpaces,
    minimap: settings.minimap,
    wordWrapByLanguage: { ...settings.wordWrapByLanguage },
    bracketPairColorization: settings.bracketPairColorization,
    guides: settings.guides,
    stickyScroll: settings.stickyScroll,
    semanticHighlighting: settings.semanticHighlighting,
    inlayHints: settings.inlayHints,
    formatOnSave: settings.formatOnSave,
    codeActionsOnSave: settings.codeActionsOnSave,
    largeFileThreshold: settings.largeFileThreshold,
    markdownPreviewMode: settings.markdownPreviewMode,
    markdownScrollSync: settings.markdownScrollSync,
  };
}

function localWorkspaceSection(): WorkspaceProjectSettings {
  const state = useWorkspaceStore.getState();
  return {
    autoScroll: state.autoScroll,
    rawTools: state.rawTools,
    fullWidth: state.fullWidth,
    blockHeightUnlimited: state.blockHeightUnlimited,
    alwaysOpenActions: state.alwaysOpenActions,
    focusZoneHighlight: state.focusZoneHighlight,
    sidebarWidths: { ...state.sidebarWidths },
    specPickerWidth: state.specPickerWidth,
    tasksSidebarView: state.tasksSidebarView,
    tasksMainView: state.tasksMainView,
    specPickerView: state.specPickerView,
    aiSessionsView: state.aiSessionsView,
  };
}

function localTasksSection(): TasksProjectSettings {
  const state = useTasksStore.getState();
  return {
    sort: state.sort,
    statusFilter: state.statusFilter,
    defaults: state.taskDefaults,
  };
}

function localSpecSection(): SpecProjectSettings {
  return { viewMode: useSpecStore.getState().viewMode };
}

function localGitSection(): GitProjectSettings {
  return { commitViewMode: useGitCommitStore.getState().viewMode };
}

function trackedFingerprint(settings: ProjectSettings): string {
  return JSON.stringify({
    editor: settings.editor,
    workspace: settings.workspace,
    tasks: settings.tasks,
    spec: settings.spec,
    git: settings.git,
  });
}

function ensureValidSettings(value: unknown, source: string): ProjectSettings {
  const validation = validateProjectSettings(value ?? {});
  if (validation.ok) return validation.value;
  console.warn(
    `[settings] Некорректные настройки проекта (${source}):`,
    validation.errors.map((issue) => `${issue.path}: ${issue.message}`).join('; '),
  );
  return {};
}

/**
 * Синхронизация настроек проекта с `.dev-brain/settings.json`.
 * Источник истины на сервере; localStorage в сторах используется как кэш/fallback.
 */
class ProjectSettingsCoordinator {
  private projectId: string | null = null;
  private activationSeq = 0;
  private applying = false;
  private saving = false;
  private subscribed = false;
  private saveTimer: number | null = null;
  private pendingPatch: ProjectSettings = {};
  private lastApplied: Partial<Record<SectionKey, string>> = {};
  private lastEffectiveFingerprint = '';

  private ensureSubscriptions() {
    if (this.subscribed) return;
    this.subscribed = true;

    useEditorStore.subscribe((state, previous) => {
      if (state.settings !== previous.settings) {
        this.onLocalChange('editor', localEditorSection());
      }
    });

    let workspaceFingerprint = JSON.stringify(localWorkspaceSection());
    useWorkspaceStore.subscribe(() => {
      const next = localWorkspaceSection();
      const fingerprint = JSON.stringify(next);
      if (fingerprint === workspaceFingerprint) return;
      workspaceFingerprint = fingerprint;
      this.onLocalChange('workspace', next);
    });

    let tasksFingerprint = JSON.stringify(localTasksSection());
    useTasksStore.subscribe(() => {
      const next = localTasksSection();
      const fingerprint = JSON.stringify(next);
      if (fingerprint === tasksFingerprint) return;
      tasksFingerprint = fingerprint;
      this.onLocalChange('tasks', next);
    });

    let specFingerprint = JSON.stringify(localSpecSection());
    useSpecStore.subscribe(() => {
      const next = localSpecSection();
      const fingerprint = JSON.stringify(next);
      if (fingerprint === specFingerprint) return;
      specFingerprint = fingerprint;
      this.onLocalChange('spec', next);
    });

    let gitFingerprint = JSON.stringify(localGitSection());
    useGitCommitStore.subscribe(() => {
      const next = localGitSection();
      const fingerprint = JSON.stringify(next);
      if (fingerprint === gitFingerprint) return;
      gitFingerprint = fingerprint;
      this.onLocalChange('git', next);
    });
  }

  private onLocalChange(section: SectionKey, value: unknown) {
    if (this.applying || !this.projectId) return;
    const fingerprint = JSON.stringify(value);
    if (this.lastApplied[section] === fingerprint) return;
    this.lastApplied[section] = fingerprint;
    this.pendingPatch = { ...this.pendingPatch, [section]: value } as ProjectSettings;
    this.scheduleSave();
  }

  private scheduleSave() {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      void this.flushPending();
    }, SAVE_DEBOUNCE_MS);
  }

  private clearSaveTimer() {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
  }

  private async flushPending() {
    const projectId = this.projectId;
    if (!projectId) return;
    const patch = this.pendingPatch;
    this.pendingPatch = {};
    if (Object.keys(patch).length === 0) return;
    this.saving = true;
    try {
      const response = await api<ProjectSettingsResponse>(`/projects/${projectId}/settings`, {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      const hasNewChanges =
        this.pendingPatch && Object.keys(this.pendingPatch).length > 0;
      if (response?.effective && projectId === this.projectId && !hasNewChanges) {
        this.lastEffectiveFingerprint = trackedFingerprint(response.effective);
      }
    } catch (error) {
      console.warn('[settings] Не удалось сохранить настройки проекта:', error);
    } finally {
      this.saving = false;
    }
  }

  private applyEffective(effective: ProjectSettings) {
    this.applying = true;
    try {
      useEditorStore
        .getState()
        .applyProjectSettings((effective.editor ?? {}) as Partial<EditorSettings>);
      useWorkspaceStore
        .getState()
        .applyProjectSettings((effective.workspace ?? {}) as WorkspaceProjectSettings);
      useTasksStore
        .getState()
        .applyProjectSettings((effective.tasks ?? {}) as TasksProjectSettings);
      useSpecStore.getState().applyProjectSettings((effective.spec ?? {}) as SpecProjectSettings);
      useGitCommitStore
        .getState()
        .applyProjectSettings((effective.git ?? {}) as GitProjectSettings);
    } finally {
      this.applying = false;
    }
    this.captureApplied();
  }

  private captureApplied() {
    this.lastApplied = {
      editor: JSON.stringify(localEditorSection()),
      workspace: JSON.stringify(localWorkspaceSection()),
      tasks: JSON.stringify(localTasksSection()),
      spec: JSON.stringify(localSpecSection()),
      git: JSON.stringify(localGitSection()),
    };
  }

  private collectLocalSections(): Required<Pick<ProjectSettings, SectionKey>> {
    return {
      editor: localEditorSection(),
      workspace: localWorkspaceSection(),
      tasks: localTasksSection(),
      spec: localSpecSection(),
      git: localGitSection(),
    };
  }

  private buildMigrationPatch(raw: ProjectSettings, effective: ProjectSettings): ProjectSettings {
    const patch: ProjectSettings = {};
    const local = this.collectLocalSections();
    const sections: SectionKey[] = ['editor', 'workspace', 'tasks', 'spec', 'git'];
    for (const section of sections) {
      if (raw?.[section] !== undefined && raw?.[section] !== null) continue;
      let localValue = local[section];
      if (section === 'editor') {
        const legacy = raw?.languages as unknown as Record<string, unknown> | undefined;
        if (legacy) {
          const editorValue: Record<string, unknown> = { ...(localValue as Record<string, unknown>) };
          for (const key of LEGACY_EDITOR_KEYS) {
            if (legacy[key] !== undefined) editorValue[key] = legacy[key];
          }
          localValue = editorValue as EditorProjectSettings;
        }
      }
      if (JSON.stringify(localValue) !== JSON.stringify(effective?.[section])) {
        (patch as Record<string, unknown>)[section] = localValue;
      }
    }
    return patch;
  }

  async activate(projectId: string) {
    if (this.projectId && this.projectId !== projectId) {
      await this.deactivate();
    }
    if (this.projectId === projectId) return;
    this.ensureSubscriptions();
    const token = ++this.activationSeq;
    this.projectId = projectId;
    this.pendingPatch = {};
    this.clearSaveTimer();

    try {
      const response = await api<ProjectSettingsResponse>(`/projects/${projectId}/settings`);
      if (token !== this.activationSeq || this.projectId !== projectId) return;
      let effective = ensureValidSettings(response?.effective, 'GET');
      const raw = ensureValidSettings(response?.raw, 'GET raw');
      const migrationPatch = this.buildMigrationPatch(raw, effective);
      if (Object.keys(migrationPatch).length > 0) {
        try {
          const saved = await api<ProjectSettingsResponse>(`/projects/${projectId}/settings`, {
            method: 'PUT',
            body: JSON.stringify(migrationPatch),
          });
          if (token !== this.activationSeq || this.projectId !== projectId) return;
          if (saved?.effective) {
            effective = ensureValidSettings(saved.effective, 'PUT migration');
          } else {
            effective = { ...effective, ...migrationPatch };
          }
        } catch (error) {
          console.warn('[settings] Не удалось мигрировать локальные настройки проекта:', error);
          effective = { ...effective, ...migrationPatch };
        }
      }
      if (token !== this.activationSeq || this.projectId !== projectId) return;
      this.applyEffective(effective);
      this.lastEffectiveFingerprint = trackedFingerprint(effective);
    } catch (error) {
      console.warn('[settings] Не удалось загрузить настройки проекта:', error);
      // Остаются значения из localStorage как fallback.
    }
  }

  async deactivate() {
    const previousProjectId = this.projectId;
    this.activationSeq += 1;
    this.projectId = null;
    this.clearSaveTimer();
    const patch = this.pendingPatch;
    this.pendingPatch = {};
    if (previousProjectId && Object.keys(patch).length > 0) {
      try {
        await api<ProjectSettingsResponse>(`/projects/${previousProjectId}/settings`, {
          method: 'PUT',
          body: JSON.stringify(patch),
        });
      } catch (error) {
        console.warn('[settings] Не удалось сохранить настройки при смене проекта:', error);
      }
    }
    this.lastApplied = {};
    this.lastEffectiveFingerprint = '';
  }

  applyRemoteSettings(projectId: string, settings: ProjectSettings) {
    if (projectId !== this.projectId || this.applying) return;
    // Не перетираем локальные изменения, которые ещё ждут/выполняют сохранение.
    if (
      this.saving ||
      this.saveTimer !== null ||
      Object.keys(this.pendingPatch).length > 0
    ) {
      return;
    }
    const valid = ensureValidSettings(settings, 'settingsChanged');
    const fingerprint = trackedFingerprint(valid);
    if (fingerprint === this.lastEffectiveFingerprint) return;
    this.applyEffective(valid);
    this.lastEffectiveFingerprint = fingerprint;
  }
}

export const projectSettingsCoordinator = new ProjectSettingsCoordinator();
