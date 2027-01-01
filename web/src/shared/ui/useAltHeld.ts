import { useEffect, useState } from 'react';

/** true, пока пользователь удерживает Alt (без Ctrl/Meta/Shift); сбрасывается на keyup/blur. */
export function useAltHeld(): boolean {
  const [altHeld, setAltHeld] = useState(false);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Alt') {
        if (!event.ctrlKey && !event.metaKey && !event.shiftKey) setAltHeld(true);
      }
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Alt') setAltHeld(false);
    };
    const handleBlur = () => setAltHeld(false);
    const handleVisibilityChange = () => {
      if (document.hidden) setAltHeld(false);
    };
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('keyup', handleKeyUp, true);
    window.addEventListener('blur', handleBlur);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('blur', handleBlur);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  return altHeld;
}
