import { Archive, Bell, Layers } from 'lucide-react';
import {
  AI_SESSIONS_VIEW_MODES,
  type AiSessionsViewMode,
} from '../view';

const VIEW_OPTIONS: Record<AiSessionsViewMode, { label: string; icon: typeof Layers }> = {
  attention: { label: 'Внимание', icon: Bell },
  all: { label: 'Все', icon: Layers },
  archive: { label: 'Архив', icon: Archive },
};

export interface AiSessionsViewSwitcherProps {
  value: AiSessionsViewMode;
  onChange: (view: AiSessionsViewMode) => void;
  className?: string;
  ariaLabel?: string;
  title?: string;
}

/** Переключатель подразделов панели «AI-сессии»: «Внимание / Все / Архив». */
export function AiSessionsViewSwitcher({
  value,
  onChange,
  className = '',
  ariaLabel = 'Что показать в списке AI-сессий',
  title = 'Alt+←/→ — переключить «Внимание / Все / Архив»',
}: AiSessionsViewSwitcherProps) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      title={title}
      data-ai-sessions-view-switcher="true"
      className={`flex shrink-0 items-center gap-0.5 ${className}`}
    >
      {AI_SESSIONS_VIEW_MODES.map((mode) => {
        const { label, icon: Icon } = VIEW_OPTIONS[mode];
        const active = value === mode;
        return (
          <button
            key={mode}
            type="button"
            data-ai-sessions-view-mode={mode}
            aria-pressed={active}
            title={`${label} (Alt+←/→)`}
            onClick={() => onChange(mode)}
            className={`flex min-w-0 flex-1 items-center justify-center gap-1 rounded px-1 py-0.5 text-[10px] transition ${
              active
                ? 'bg-blue-600/25 text-blue-200'
                : 'text-slate-400 hover:bg-white/5 hover:text-slate-200'
            }`}
          >
            <Icon size={11} className="shrink-0" />
            <span className="truncate">{label}</span>
          </button>
        );
      })}
    </div>
  );
}
