import type { SpecPathChip } from '@/shared/specPaths';
import { SpecChip } from './SpecChips';

interface SessionChipsProps {
  chips: SpecPathChip[];
  /** Сколько чипов максимум показывать в строке списка; остальные — счётчиком `+N`. */
  maxVisible?: number;
}

/**
 * Одна строка чипов в списке сессий: без переноса, с усечением длинных чипов
 * и счётчиком `+N` для скрытых. Полный список — в preview-тултипе.
 */
export function SessionChips({ chips, maxVisible = 2 }: SessionChipsProps) {
  if (chips.length === 0) return null;
  const visible = chips.slice(0, maxVisible);
  const hiddenCount = chips.length - visible.length;
  return (
    <span
      data-session-chips="true"
      className="session-chip-line flex min-w-0 flex-nowrap items-center gap-1 overflow-hidden"
    >
      {visible.map((chip) => (
        <span key={chip.token} className="flex min-w-0 shrink items-center">
          <SpecChip chip={chip} />
        </span>
      ))}
      {hiddenCount > 0 && (
        <span
          data-session-chips-more="true"
          title={`Ещё чипов: ${hiddenCount} (подробнее в превью справа)`}
          className="shrink-0 rounded border border-slate-600/70 bg-slate-700/40 px-1 text-[10px] font-medium leading-4 text-slate-300"
        >
          +{hiddenCount}
        </span>
      )}
    </span>
  );
}
