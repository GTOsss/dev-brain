import { useEffect } from 'react';
import { useProjectsStore } from '@/modules/projects/store';
import { languageRuntime } from '@/modules/editor/languages/languageRuntime';
import { documentService } from '@/modules/editor/documents/documentService';
import { projectSettingsCoordinator } from '@/modules/settings/projectSettingsCoordinator';

/**
 * Связывает активный проект с реестром языков, LSP-шлюзом и TextMate-воркером.
 * Компонент живёт на уровне layout, поэтому языковые сервисы не зависят от
 * того, открыта ли сейчас панель редактора или AI-чата.
 */
export function EditorWorkspaceBridge() {
  const activeProjectId = useProjectsStore((state) => state.activeProjectId);
  const activeProjectPath = useProjectsStore(
    (state) => state.projects.find((project) => project.id === state.activeProjectId)?.path ?? null,
  );

  useEffect(() => {
    if (activeProjectId && activeProjectPath) {
      void languageRuntime.setActiveProject(activeProjectId);
    } else if (!activeProjectId) {
      void languageRuntime.setActiveProject(null);
    }
  }, [activeProjectId, activeProjectPath]);

  useEffect(() => {
    if (activeProjectId && activeProjectPath) {
      void projectSettingsCoordinator.activate(activeProjectId);
    } else if (!activeProjectId) {
      void projectSettingsCoordinator.deactivate();
    }
  }, [activeProjectId, activeProjectPath]);

  useEffect(() => {
    const stopAutoSave = documentService.startAutoSave();
    return () => stopAutoSave();
  }, []);

  useEffect(
    () => () => {
      void projectSettingsCoordinator.deactivate();
      void languageRuntime.stop();
    },
    [],
  );

  return null;
}
