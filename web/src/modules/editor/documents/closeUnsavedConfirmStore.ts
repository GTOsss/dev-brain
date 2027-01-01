import { create } from 'zustand';

export interface CloseUnsavedConfirmRequest {
  id: number;
  fileName: string;
  resolve: (confirmed: boolean) => void;
}

interface CloseUnsavedConfirmState {
  request: CloseUnsavedConfirmRequest | null;
  show: (fileName: string) => Promise<boolean>;
  confirm: () => void;
  cancel: () => void;
}

let nextRequestId = 1;

/**
 * Состояние модального подтверждения закрытия изменённого файла без сохранения
 * (регламент модальных окон — `.spec/9-хоткеи/9-1-хоткеи-и-их-поведение.md`, 1.4).
 * `documentService.closeTab` ждёт результат через `requestCloseUnsavedConfirm`,
 * а диалог смонтирован в `AppLayout`.
 */
export const useCloseUnsavedConfirmStore = create<CloseUnsavedConfirmState>((set, get) => ({
  request: null,

  show: (fileName) => {
    if (typeof window === 'undefined') return Promise.resolve(true);
    // Пока открыт диалог, повторное закрытие другой вкладки не ставит второй поверх него.
    if (get().request) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      set({ request: { id: nextRequestId++, fileName, resolve } });
    });
  },

  confirm: () => {
    const request = get().request;
    if (!request) return;
    set({ request: null });
    request.resolve(true);
  },

  cancel: () => {
    const request = get().request;
    if (!request) return;
    set({ request: null });
    request.resolve(false);
  },
}));

/** Показывает модальное подтверждение закрытия изменённого файла; `true` — закрыть без сохранения. */
export function requestCloseUnsavedConfirm(fileName: string): Promise<boolean> {
  return useCloseUnsavedConfirmStore.getState().show(fileName);
}
