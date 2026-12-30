import { FileText, Layers, ListTodo } from 'lucide-react';
import { SPEC_VIEW_MODES, type SpecViewMode } from '@/modules/spec/view';

const VIEW_OPTIONS: Record<SpecViewMode, { label: string; icon: typeof Layers }> = {
  all: { label: 'Всё', icon: Layers },
  spec: { label: 'Спека', icon: FileText },
  tasks: { label: 'Задачи', icon: ListTodo },
};

export interface SpecViewSwitcherProps {
  value: SpecViewMode;
  onChange: (view: SpecViewMode) => void;
  /** Атрибут кнопки со значением режима (для тестов/отладки). */
  modeAttribute: 'data-tasks-sidebar-view-mode' | 'data-spec-picker-view-mode';
  className?: string;
  ariaLabel?: string;
  title?: string;
}

/** Общий переключатель режимов «Всё / Спека / Задачи» для сайдбара Alt+3 и SpecPicker. */
export function SpecViewSwitcher({
  value,
  onChange,
  modeAttribute,
  className = '',
  ariaLabel = 'Что показать: спецификация и задачи',
  title = 'Alt+←/→ — переключить «Всё / Спека / Задачи»',
}: SpecViewSwitcherProps) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      title={title}
      className={`flex shrink-0 items-center gap-0.5 ${className}`}
    >
      {SPEC_VIEW_MODES.map((mode) => {
        const { label, icon: Icon } = VIEW_OPTIONS[mode];
        const active = value === mode;
        const modeAttrs =
          modeAttribute === 'data-tasks-sidebar-view-mode'
            ? { 'data-tasks-sidebar-view-mode': mode }
            : { 'data-spec-picker-view-mode': mode };
        return (
          <button
            key={mode}
            type="button"
            {...modeAttrs}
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
