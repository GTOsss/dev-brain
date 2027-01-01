import {
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';
import { FilePlus, FolderPlus, ListTodo } from 'lucide-react';
import { TASKS_CREATE_MENU_ITEMS, type TasksCreateEntity } from '../specCreate';

interface TasksCreateMenuProps {
  x: number;
  y: number;
  menuRef: RefObject<HTMLDivElement | null>;
  onSelect: (id: TasksCreateEntity) => void;
  onEscape: () => void;
}

const MENU_ICONS: Record<TasksCreateEntity, typeof FolderPlus> = {
  directory: FolderPlus,
  spec: FilePlus,
  task: ListTodo,
};

/** Меню выбора создаваемой сущности в разделе «Задачи и спецификация». */
export function TasksCreateMenu({
  x,
  y,
  menuRef,
  onSelect,
  onEscape,
}: TasksCreateMenuProps) {
  const firstItemRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() =>
      firstItemRef.current?.focus({ preventScroll: true }),
    );
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const menu = menuRef.current;
    if (!menu) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      const items = Array.from(
        menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'),
      );
      if (items.length === 0) return;
      const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const nextIndex =
        currentIndex < 0
          ? delta > 0
            ? 0
            : items.length - 1
          : (currentIndex + delta + items.length) % items.length;
      items[nextIndex]?.focus({ preventScroll: true });
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onEscape();
    }
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Создать…"
      data-tasks-create-menu="true"
      className="fixed z-[140] w-60 rounded-lg border border-slate-700 bg-[#2b2d30] p-1.5 shadow-2xl"
      style={{ left: x, top: y }}
      onMouseDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={handleKeyDown}
    >
      <div className="px-2 pb-1 pt-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
        Создать
      </div>
      {TASKS_CREATE_MENU_ITEMS.map((item, index) => {
        const Icon = MENU_ICONS[item.id];
        return (
          <button
            key={item.id}
            ref={index === 0 ? firstItemRef : undefined}
            type="button"
            role="menuitem"
            data-tasks-create-menu-item={item.id}
            onClick={() => onSelect(item.id)}
            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-slate-200 transition hover:bg-white/10 hover:text-white focus:bg-white/10 focus:text-white focus:outline-none"
          >
            <Icon size={13} className="shrink-0 text-slate-400" />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{item.label}</span>
              <span className="block text-[10px] text-slate-500">{item.hint}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
