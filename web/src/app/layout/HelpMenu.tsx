import { useCallback, useEffect, useRef, useState } from 'react';
import { HelpCircle } from 'lucide-react';
import { useOpenCodeAuthStore } from '@/modules/opencode-auth';
import { AboutDialog } from './AboutDialog';

/**
 * Кнопка Help в нижнем блоке activity bar и её меню с пунктом About.
 * Порядок кнопок панелей (Alt+1/2/3) она не сдвигает; видна на всех
 * авторизованных экранах независимо от активного проекта и сайдбара.
 */
export function HelpMenu() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const openOpenCodeAuthDialog = useOpenCodeAuthStore((s) => s.openDialog);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const closeMenu = useCallback((restoreFocus = false) => {
    setMenuOpen(false);
    if (restoreFocus) buttonRef.current?.focus({ preventScroll: true });
  }, []);

  const closeAbout = useCallback(() => {
    setAboutOpen(false);
    window.requestAnimationFrame(() => {
      buttonRef.current?.focus({ preventScroll: true });
    });
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const focusMenuItem = () => {
      menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({
        preventScroll: true,
      });
    };
    focusMenuItem();

    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        focusMenuItem();
      } else if (event.key === 'Tab') {
        closeMenu(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menuOpen, closeMenu]);

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        title="Help"
        aria-label="Help"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-controls="help-menu"
        data-help-button="true"
        onClick={() => setMenuOpen((open) => !open)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setMenuOpen(true);
          }
        }}
        className={`flex h-10 w-10 items-center justify-center rounded-lg transition ${
          menuOpen
            ? 'bg-white/10 text-white'
            : 'text-slate-400 hover:bg-white/5 hover:text-slate-100'
        }`}
      >
        <HelpCircle size={18} />
      </button>

      {menuOpen && (
        <div
          ref={menuRef}
          id="help-menu"
          role="menu"
          aria-label="Help"
          data-help-menu="true"
          className="absolute bottom-0 left-full z-[120] ml-2 w-56 rounded-lg border border-slate-700 bg-[#2b2d30] p-1 shadow-2xl"
        >
          <button
            type="button"
            role="menuitem"
            data-help-opencode-auth="true"
            onClick={() => {
              closeMenu(true);
              openOpenCodeAuthDialog();
            }}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-slate-200 outline-none transition hover:bg-white/10 hover:text-white focus:bg-white/10 focus:text-white"
          >
            Авторизация OpenCode…
          </button>
          <button
            type="button"
            role="menuitem"
            data-help-about="true"
            onClick={() => {
              closeMenu(false);
              setAboutOpen(true);
            }}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-slate-200 outline-none transition hover:bg-white/10 hover:text-white focus:bg-white/10 focus:text-white"
          >
            About
          </button>
        </div>
      )}

      <AboutDialog open={aboutOpen} onClose={closeAbout} />
    </div>
  );
}
