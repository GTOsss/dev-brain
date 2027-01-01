import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { AltMnemonicText } from '@/shared/ui/AltMnemonicText';
import { TASKS_SORT_OPEN_EVENT, TASKS_SORT_SHORTCUT } from '@/shared/ui/shortcuts';
import type { TaskSort } from '../taskView';

interface SortOption {
  value: TaskSort;
  label: string;
  mnemonic?: string;
}

const SORT_OPTIONS: readonly SortOption[] = [
  { value: 'updated', label: 'По дате изменения' },
  { value: 'created', label: 'По дате создания', mnemonic: 'т' },
  { value: 'priority', label: 'По приоритету' },
];

interface TasksSortControlProps {
  sort: TaskSort;
  onSelect: (sort: TaskSort) => void;
  altHeld: boolean;
}

/**
 * Доступный combobox сортировки задач (режим «Задачи»): Alt+T фокусирует и
 * раскрывает список, ↑/↓/Enter/Esc работают с клавиатуры, выбор по Enter или
 * мышью применяет сортировку и возвращает фокус в список задач.
 */
export function TasksSortControl({ sort, onSelect, altHeld }: TasksSortControlProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(() =>
    Math.max(0, SORT_OPTIONS.findIndex((option) => option.value === sort)),
  );
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listboxId = useId();

  const currentOption =
    SORT_OPTIONS.find((option) => option.value === sort) ??
    SORT_OPTIONS.find((option) => option.value === 'created') ??
    SORT_OPTIONS[0];
  const optionId = (index: number) => `${listboxId}-option-${index}`;

  const syncActiveWithSort = () =>
    setActiveIndex(Math.max(0, SORT_OPTIONS.findIndex((option) => option.value === sort)));

  const openDropdown = () => {
    syncActiveWithSort();
    setOpen(true);
    triggerRef.current?.focus({ preventScroll: true });
  };

  const closeDropdown = (focusTrigger: boolean) => {
    setOpen(false);
    if (focusTrigger) triggerRef.current?.focus({ preventScroll: true });
  };

  const applySort = (value: TaskSort) => {
    setOpen(false);
    onSelect(value);
    document
      .querySelector<HTMLElement>('[data-tasks-list="true"]')
      ?.focus({ preventScroll: true });
  };

  useEffect(() => {
    const handleOpenRequest = () => {
      setActiveIndex(Math.max(0, SORT_OPTIONS.findIndex((option) => option.value === sort)));
      setOpen(true);
      triggerRef.current?.focus({ preventScroll: true });
    };
    window.addEventListener(TASKS_SORT_OPEN_EVENT, handleOpenRequest);
    return () => window.removeEventListener(TASKS_SORT_OPEN_EVENT, handleOpenRequest);
  }, [sort]);

  useEffect(() => {
    if (!open) {
      syncActiveWithSort();
      return;
    }
    const handleDocumentMouseDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handleDocumentMouseDown, true);
    return () => document.removeEventListener('mousedown', handleDocumentMouseDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sort]);

  const moveActive = (delta: number) => {
    setActiveIndex(
      (previous) => (previous + delta + SORT_OPTIONS.length) % SORT_OPTIONS.length,
    );
  };

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      if (!open) {
        openDropdown();
      } else {
        moveActive(event.key === 'ArrowDown' ? 1 : -1);
      }
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      if (!open) {
        openDropdown();
      } else {
        const option = SORT_OPTIONS[activeIndex] ?? currentOption;
        applySort(option.value);
      }
      return;
    }
    if (event.key === 'Escape') {
      if (!open) return;
      event.preventDefault();
      event.stopPropagation();
      closeDropdown(true);
      return;
    }
    if (event.key === 'Tab' && open) {
      setOpen(false);
    }
  };

  return (
    <div
      ref={rootRef}
      data-tasks-sort-control="true"
      className="relative ml-auto"
      onBlur={(event) => {
        if (!open) return;
        const next = event.relatedTarget as Node | null;
        if (!next || !rootRef.current?.contains(next)) setOpen(false);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={open ? optionId(activeIndex) : undefined}
        aria-label="Сортировка задач"
        title={`Сортировка задач (${TASKS_SORT_SHORTCUT})`}
        data-tasks-sort-trigger="true"
        onClick={() => {
          if (open) closeDropdown(false);
          else openDropdown();
        }}
        onKeyDown={handleTriggerKeyDown}
        className="flex items-center gap-1 rounded border border-slate-700 bg-[#1e1f22] px-1 py-1 text-[11px] text-slate-300 outline-none hover:border-slate-500 hover:text-slate-100 focus:border-blue-500"
      >
        <span>
          <AltMnemonicText
            text={currentOption.label}
            mnemonic={currentOption.mnemonic}
            show={altHeld}
          />
        </span>
        <ChevronDown
          size={11}
          aria-hidden="true"
          className={`shrink-0 transition ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open && (
        <div
          id={listboxId}
          role="listbox"
          aria-label="Сортировка задач"
          tabIndex={-1}
          data-tasks-sort-list="true"
          onKeyDown={handleTriggerKeyDown}
          className="absolute right-0 top-full z-50 mt-1 w-44 rounded border border-slate-700 bg-[#1e1f22] p-0.5 shadow-2xl"
        >
          {SORT_OPTIONS.map((option, index) => {
            const selected = option.value === sort;
            const active = index === activeIndex;
            return (
              <div
                key={option.value}
                id={optionId(index)}
                role="option"
                aria-selected={selected}
                data-tasks-sort-option={option.value}
                title={
                  option.value === 'created'
                    ? `${option.label} (${TASKS_SORT_SHORTCUT})`
                    : option.label
                }
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => applySort(option.value)}
                className={`flex cursor-pointer select-none items-center gap-1 rounded px-1.5 py-1 text-[11px] text-slate-200 ${
                  active ? 'bg-blue-600/25 text-blue-100' : 'hover:bg-white/5'
                }`}
              >
                <span className="flex w-3 shrink-0 justify-center">
                  {selected && <Check size={11} aria-hidden="true" />}
                </span>
                <span>
                  <AltMnemonicText
                    text={option.label}
                    mnemonic={option.mnemonic}
                    show={altHeld}
                  />
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
