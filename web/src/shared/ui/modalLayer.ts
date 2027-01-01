import { useEffect, useRef } from 'react';

const modalLayers: symbol[] = [];

/**
 * Регистрирует открытый модальный слой в общем стеке (регламент 9-1.4).
 * Слои обрабатывают `Esc`, `Ctrl/Cmd+Enter` и `Tab` только когда слой верхний:
 * вложенная модалка получает клавиши раньше и не пропускает их нижележащим.
 */
export function useModalLayer(active: boolean): symbol {
  const tokenRef = useRef<symbol | null>(null);
  const token = tokenRef.current ?? (tokenRef.current = Symbol('modal-layer'));
  useEffect(() => {
    if (!active) return;
    modalLayers.push(token);
    return () => {
      const index = modalLayers.lastIndexOf(token);
      if (index >= 0) modalLayers.splice(index, 1);
    };
  }, [active, token]);
  return token;
}

export function isTopModalLayer(token: symbol): boolean {
  return modalLayers.length > 0 && modalLayers[modalLayers.length - 1] === token;
}
