import { documentService } from './documents/documentService';
import { languageRuntime } from './languages/languageRuntime';
import { useFileTreeStore } from '@/modules/projects/fileTreeStore';
import { useEditorStore } from './store';

type PrepareHook = () => Promise<void>;

let explicitSavePrepareHook: PrepareHook | null = null;
let statusClearTimer: number | null = null;

/**
 * Хук, который EditorArea регистрирует для выполнения on-save действий
 * (форматирование, organize imports / fix all) при явном сохранении.
 */
export function setExplicitSavePrepareHook(hook: PrepareHook): () => void {
  explicitSavePrepareHook = hook;
  return () => {
    if (explicitSavePrepareHook === hook) explicitSavePrepareHook = null;
  };
}

function showStatus(message: string) {
  const store = useEditorStore.getState();
  store.setStatusMessage(message);
  if (statusClearTimer !== null) window.clearTimeout(statusClearTimer);
  statusClearTimer = window.setTimeout(() => {
    statusClearTimer = null;
    if (useEditorStore.getState().statusMessage === message) {
      useEditorStore.getState().setStatusMessage(null);
    }
  }, 2500);
}

/**
 * Ctrl+S в стиле WebStorm: явно сохраняет все изменённые буферы и запускает
 * пересборку — переподключение языкового шлюза (документы переоткрываются,
 * диагностики и индексы пересчитываются заново) и обновление дерева/Git-статусов.
 * Автосохранение при наборе текста пересборку не запускает.
 */
export async function rebuildProject(): Promise<void> {
  if (explicitSavePrepareHook) {
    try {
      await explicitSavePrepareHook();
    } catch {
      // Ошибка форматирования/quick-fix не должна отменять сохранение.
    }
  }
  await documentService.saveAllImmediate(false);
  languageRuntime.rebuildLanguageServices();
  void useFileTreeStore.getState().refresh({ silent: true });
  showStatus('Проект пересобран');
}
