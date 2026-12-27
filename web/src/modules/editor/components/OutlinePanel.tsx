import { useMemo } from 'react';
import { ChevronRight } from 'lucide-react';

export interface OutlineRange {
  start: { line: number; character: number };
  end: { line: number; character: number };
}

export interface OutlineSymbol {
  name: string;
  detail?: string;
  kind: number;
  range: OutlineRange;
  selectionRange?: OutlineRange;
  children?: OutlineSymbol[];
}

export interface OutlineFlatItem {
  symbol: OutlineSymbol;
  depth: number;
}

export function flattenOutline(symbols: OutlineSymbol[], depth = 0): OutlineFlatItem[] {
  const result: OutlineFlatItem[] = [];
  for (const symbol of symbols) {
    result.push({ symbol, depth });
    if (symbol.children && symbol.children.length > 0) {
      result.push(...flattenOutline(symbol.children, depth + 1));
    }
  }
  return result;
}

export function symbolKindLabel(kind: number): string {
  const labels: Record<number, string> = {
    1: 'module',
    2: 'модуль',
    3: 'namespace',
    4: 'пакет',
    5: 'класс',
    6: 'метод',
    7: 'свойство',
    8: 'поле',
    9: 'конструктор',
    10: 'enum',
    11: 'интерфейс',
    12: 'функция',
    13: 'переменная',
    14: 'константа',
    15: 'строка',
    16: 'число',
    17: 'boolean',
    18: 'массив',
    19: 'объект',
    20: 'ключ',
    21: 'null',
    22: 'enum-член',
    23: 'структура',
    24: 'событие',
    25: 'оператор',
    26: 'type parameter',
  };
  return labels[kind] ?? 'символ';
}

interface OutlinePanelProps {
  symbols: OutlineSymbol[];
  activeLine: number;
  loading: boolean;
  onReveal: (symbol: OutlineSymbol) => void;
}

export function OutlinePanel({ symbols, activeLine, loading, onReveal }: OutlinePanelProps) {
  const flat = useMemo(() => flattenOutline(symbols), [symbols]);
  const activeSymbol = useMemo(() => {
    let best: OutlineSymbol | null = null;
    const visit = (items: OutlineSymbol[]) => {
      for (const item of items) {
        const range = item.range;
        if (activeLine >= range.start.line && activeLine <= range.end.line) {
          if (
            !best ||
            range.end.line - range.start.line <= best.range.end.line - best.range.start.line
          ) {
            best = item;
          }
        }
        if (item.children) visit(item.children);
      }
    };
    visit(symbols);
    return best as OutlineSymbol | null;
  }, [symbols, activeLine]);

  return (
    <div className="flex h-full min-h-0 w-56 shrink-0 flex-col border-l border-black/40 bg-[#2c2c3b]">
      <div className="flex h-8 shrink-0 items-center px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
        Структура файла
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {loading && flat.length === 0 && (
          <div className="px-3 py-2 text-xs text-slate-500">Загрузка символов…</div>
        )}
        {!loading && flat.length === 0 && (
          <div className="px-3 py-2 text-xs leading-relaxed text-slate-500">
            Символы не найдены. Для этого языка outline может быть недоступен.
          </div>
        )}
        {flat.map(({ symbol, depth }) => {
          const active = activeSymbol === symbol;
          const line = (symbol.selectionRange ?? symbol.range).start.line + 1;
          return (
            <button
              key={`${symbol.name}:${symbol.range.start.line}:${symbol.range.start.character}:${depth}`}
              type="button"
              title={`${symbolKindLabel(symbol.kind)} · строка ${line}`}
              onClick={() => onReveal(symbol)}
              className={`flex w-full items-center gap-1 py-[3px] pr-2 text-left text-[12px] transition ${
                active ? 'bg-blue-600/20 text-blue-200' : 'text-slate-300 hover:bg-white/5'
              }`}
              style={{ paddingLeft: 8 + depth * 12 }}
            >
              <ChevronRight size={11} className="shrink-0 text-slate-600" />
              <span className="truncate">{symbol.name}</span>
              {symbol.detail && (
                <span className="ml-1 truncate text-[10px] text-slate-500">{symbol.detail}</span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
