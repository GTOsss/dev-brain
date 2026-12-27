import { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Hash, Loader2, Search } from 'lucide-react';

export interface QuickOpenItem {
  id: string;
  label: string;
  detail?: string;
  description?: string;
  icon?: 'file' | 'symbol' | 'hierarchy';
  action: () => void;
}

interface QuickOpenProps {
  title: string;
  placeholder: string;
  items: QuickOpenItem[];
  loading?: boolean;
  emptyText?: string;
  filterLocally?: boolean;
  onQueryChange?: (query: string) => void;
  onClose: () => void;
}

export function QuickOpen({
  title,
  placeholder,
  items,
  loading,
  emptyText,
  filterLocally,
  onQueryChange,
  onClose,
}: QuickOpenProps) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    setSelected(0);
  }, [items]);

  const visibleItems = useMemo(() => {
    if (!filterLocally || !query.trim()) return items;
    const needle = query.trim().toLowerCase();
    return items.filter((item) => {
      const haystack = `${item.label} ${item.detail ?? ''} ${item.description ?? ''}`.toLowerCase();
      return haystack.includes(needle);
    });
  }, [items, query, filterLocally]);

  useEffect(() => {
    const element = listRef.current?.querySelector<HTMLElement>(`[data-index="${selected}"]`);
    element?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const handleQuery = (value: string) => {
    setQuery(value);
    onQueryChange?.(value);
  };

  const choose = (index: number) => {
    const item = visibleItems[index];
    if (!item) return;
    onClose();
    item.action();
  };

  return (
    <div
      className="absolute inset-x-0 top-2 z-50 mx-auto flex w-[min(680px,92%)] flex-col overflow-hidden rounded-xl border border-slate-700 bg-[#2c2c3b] shadow-2xl"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          onClose();
        } else if (event.key === 'ArrowDown') {
          event.preventDefault();
          setSelected((value) => Math.min(visibleItems.length - 1, value + 1));
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          setSelected((value) => Math.max(0, value - 1));
        } else if (event.key === 'Enter') {
          event.preventDefault();
          choose(selected);
        }
      }}
    >
      <div className="flex items-center gap-2 border-b border-slate-700/70 px-3 py-2">
        <Search size={15} className="shrink-0 text-blue-400" />
        <span className="shrink-0 text-xs font-medium text-slate-300">{title}</span>
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => handleQuery(event.target.value)}
          placeholder={placeholder}
          className="min-w-0 flex-1 bg-transparent text-sm text-slate-100 outline-none placeholder:text-slate-500"
        />
        {loading && <Loader2 size={14} className="animate-spin text-slate-400" />}
      </div>
      <div ref={listRef} className="max-h-[min(420px,60vh)] overflow-y-auto py-1">
        {visibleItems.length === 0 && !loading && (
          <div className="px-3 py-4 text-xs text-slate-500">
            {emptyText ?? 'Ничего не найдено'}
          </div>
        )}
        {visibleItems.slice(0, 200).map((item, index) => (
          <button
            key={item.id}
            type="button"
            data-index={index}
            onMouseEnter={() => setSelected(index)}
            onClick={() => choose(index)}
            className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition ${
              index === selected ? 'bg-blue-600/30 text-white' : 'text-slate-300 hover:bg-white/5'
            }`}
          >
            {item.icon === 'symbol' || item.icon === 'hierarchy' ? (
              <Hash size={13} className="shrink-0 text-purple-300" />
            ) : (
              <FileText size={13} className="shrink-0 text-blue-300" />
            )}
            <span className="min-w-0 flex-1">
              <span className="block truncate">{item.label}</span>
              {(item.detail || item.description) && (
                <span className="block truncate text-[10px] text-slate-500">
                  {[item.detail, item.description].filter(Boolean).join(' · ')}
                </span>
              )}
            </span>
          </button>
        ))}
      </div>
      <div className="flex shrink-0 items-center gap-3 border-t border-slate-700/70 bg-[#232528] px-3 py-1.5 text-[10px] text-slate-500">
        <span>↑↓ — выбор</span>
        <span>Enter — открыть</span>
        <span>Esc — закрыть</span>
      </div>
    </div>
  );
}
