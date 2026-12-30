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

function requestEditorFocusIfMounted() {
  if (typeof document === 'undefined') return;
  if (!document.querySelector('.monaco-editor')) return;
  useEditorStore.getState().requestFocus();
}

/**
 * Alt+←/→: переключить активную вкладку редактора по кругу и перевести фокус в редактор.
 */
export function switchEditorTab(direction: 'prev' | 'next'): boolean {
  const state = useEditorStore.getState();
  if (state.tabs.length < 2) return false;
  const index = state.tabs.findIndex((tab) => tab.uri === state.activeUri);
  if (index === -1) return false;
  const step = direction === 'next' ? 1 : -1;
  const next = state.tabs[(index + step + state.tabs.length) % state.tabs.length];
  if (!next) return false;
  state.setActive(next.uri);
  requestEditorFocusIfMounted();
  return true;
}

/**
 * Ctrl+F4: закрыть активную вкладку и сразу перевести фокус в соседний открытый файл,
 * чтобы с ним можно было продолжить работу или так же закрыть его.
 */
export async function closeActiveEditorTab(): Promise<void> {
  const uri = useEditorStore.getState().activeUri;
  if (!uri) return;
  await documentService.closeTab(uri);
  if (useEditorStore.getState().activeUri !== uri) {
    requestEditorFocusIfMounted();
  }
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
