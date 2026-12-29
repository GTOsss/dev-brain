import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { Loader2, MessageSquare, Plus, Search, Trash2, X } from 'lucide-react';
import { getListPageStep, getPageTargetIndex } from '@/shared/ui/listKeyboard';
import { useProjectsStore } from '@/modules/projects';
import { useSessionsStore } from '@/modules/sessions/store';

interface SpeedSearchState {
  query: string;
  matchIndex: number;
}

function focusComposerTextarea() {
  const focus = () => {
    document
      .querySelector<HTMLTextAreaElement>('[data-session-composer="true"]')
      ?.focus({ preventScroll: true });
  };
  window.requestAnimationFrame(() => {
    focus();
    window.requestAnimationFrame(focus);
  });
}

export function AiSessionsPanel() {
  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const { sessions, activeSessionId, pending, loading, error, create, remove, select } =
    useSessionsStore();

  const [cursorId, setCursorId] = useState<string | null>(activeSessionId);
  const [listFocused, setListFocused] = useState(false);
  const [speedSearch, setSpeedSearch] = useState<SpeedSearchState | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const speedSearchInputRef = useRef<HTMLInputElement | null>(null);
  const speedSearchOpen = speedSearch !== null;

  useEffect(() => {
    setCursorId(activeSessionId);
  }, [activeSessionId]);

  useEffect(() => {
    setCursorId((previous) => {
      if (previous && sessions.some((session) => session.id === previous)) return previous;
      if (activeSessionId && sessions.some((session) => session.id === activeSessionId)) {
        return activeSessionId;
      }
      return sessions[0]?.id ?? null;
    });
  }, [sessions, activeSessionId]);

  useEffect(() => {
    if (!cursorId) return;
    rowRefs.current.get(cursorId)?.scrollIntoView({ block: 'nearest' });
  }, [cursorId]);

  useEffect(() => {
    if (!speedSearchOpen) return;
    const input = speedSearchInputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    const length = input.value.length;
    input.setSelectionRange(length, length);
  }, [speedSearchOpen]);

  const speedSearchMatches = useMemo(() => {
    const query = speedSearch?.query.trim().toLowerCase() ?? '';
    if (!query) return [];
    return sessions.filter((session) => session.title.toLowerCase().includes(query));
  }, [sessions, speedSearch?.query]);

  const findSpeedSearchMatches = (query: string) => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    return sessions.filter((session) => session.title.toLowerCase().includes(needle));
  };

  const startSpeedSearch = (initialKey: string) => {
    const matches = findSpeedSearchMatches(initialKey);
    let matchIndex = 0;
    if (cursorId) {
      const currentMatch = matches.findIndex((session) => session.id === cursorId);
      if (currentMatch >= 0) {
        matchIndex = currentMatch;
      } else {
        const cursorIndex = sessions.findIndex((session) => session.id === cursorId);
        const after = matches.findIndex(
          (session) => sessions.findIndex((item) => item.id === session.id) > cursorIndex,
        );
        matchIndex = after >= 0 ? after : 0;
      }
    }
    setSpeedSearch({ query: initialKey, matchIndex });
    if (matches[matchIndex]) setCursorId(matches[matchIndex].id);
  };

  const updateSpeedSearchQuery = (value: string) => {
    const matches = findSpeedSearchMatches(value);
    const currentMatch = matches.findIndex((session) => session.id === cursorId);
    const matchIndex = currentMatch >= 0 ? currentMatch : 0;
    setSpeedSearch({ query: value, matchIndex });
    if (matches[matchIndex]) setCursorId(matches[matchIndex].id);
  };

  const moveSpeedSearch = (delta: number) => {
    if (!speedSearch) return;
    const matches = findSpeedSearchMatches(speedSearch.query);
    if (matches.length === 0) return;
    const base = Math.min(Math.max(0, speedSearch.matchIndex), matches.length - 1);
    const matchIndex = (base + delta + matches.length) % matches.length;
    setSpeedSearch({ ...speedSearch, matchIndex });
    setCursorId(matches[matchIndex].id);
  };

  const closeSpeedSearch = (refocusList = true) => {
    setSpeedSearch(null);
    if (refocusList) {
      window.requestAnimationFrame(() => listRef.current?.focus({ preventScroll: true }));
    }
  };

  const activeSpeedSearchIndex =
    speedSearch && speedSearchMatches.length > 0
      ? Math.min(Math.max(0, speedSearch.matchIndex), speedSearchMatches.length - 1)
      : -1;

  const openSession = (id: string) => {
    setSpeedSearch(null);
    setCursorId(id);
    void select(id);
    focusComposerTextarea();
  };

  const handleListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (sessions.length === 0) return;
    const key = event.key;
    const currentIndex = cursorId ? sessions.findIndex((s) => s.id === cursorId) : -1;

    if (
      key === 'ArrowDown' ||
      key === 'ArrowUp' ||
      key === 'PageDown' ||
      key === 'PageUp' ||
      key === 'Home' ||
      key === 'End'
    ) {
      event.preventDefault();
      let nextIndex = 0;
      if (key === 'Home') nextIndex = 0;
      else if (key === 'End') nextIndex = sessions.length - 1;
      else if (key === 'PageDown' || key === 'PageUp') {
        const referenceRow = cursorId
          ? rowRefs.current.get(cursorId)
          : sessions[0]
            ? rowRefs.current.get(sessions[0].id)
            : null;
        const pageStep = getListPageStep(listRef.current, referenceRow);
        nextIndex = getPageTargetIndex(
          key === 'PageDown' ? 'down' : 'up',
          currentIndex,
          sessions.length,
          pageStep,
        );
      } else if (currentIndex < 0) nextIndex = key === 'ArrowDown' ? 0 : sessions.length - 1;
      else {
        const delta = key === 'ArrowDown' ? 1 : -1;
        nextIndex = Math.min(
          sessions.length - 1,
          Math.max(0, currentIndex + delta),
        );
      }
      const target = sessions[nextIndex];
      if (target) setCursorId(target.id);
      return;
    }

    if (key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      const target = sessions.find((session) => session.id === cursorId) ?? sessions[0];
      if (target) openSession(target.id);
      return;
    }

    if (
      key.length === 1 &&
      key !== ' ' &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      startSpeedSearch(key);
    }
  };

  const handleSpeedSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveSpeedSearch(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveSpeedSearch(-1);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const index = activeSpeedSearchIndex >= 0 ? activeSpeedSearchIndex : 0;
      const match = speedSearchMatches[index];
      if (match) openSession(match.id);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSpeedSearch();
    }
  };

  const renderSessionTitle = (title: string) => {
    if (!speedSearch) return title;
    const query = speedSearch.query.trim();
    if (!query) return title;
    const index = title.toLowerCase().indexOf(query.toLowerCase());
    if (index === -1) return title;
    return (
      <>
        {title.slice(0, index)}
        <span className="rounded-sm bg-blue-500/50 text-white">
          {title.slice(index, index + query.length)}
        </span>
        {title.slice(index + query.length)}
      </>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center justify-between px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
        <span>AI-сессии</span>
        <button
          type="button"
          title="Новая AI-сессия (Ctrl+Alt+N)"
          disabled={!activeProjectId || loading}
          onClick={() => activeProjectId && void create(activeProjectId)}
          className="rounded p-1 text-slate-300 transition hover:bg-white/10 hover:text-white disabled:cursor-default disabled:opacity-40"
        >
          <Plus size={15} />
        </button>
      </div>

      {error && <div className="shrink-0 px-3 pb-2 text-xs text-red-400">{error}</div>}

      <div
        ref={listRef}
        data-session-list="true"
        role="listbox"
        aria-label="Список AI-сессий"
        tabIndex={0}
        onKeyDown={handleListKeyDown}
        onFocus={() => setListFocused(true)}
        onBlur={() => setListFocused(false)}
        className={`min-h-0 flex-1 overflow-y-auto py-1 outline-none ${
          listFocused ? 'ring-1 ring-inset ring-blue-500/40' : ''
        }`}
      >
        {!activeProjectId ? (
          <div className="px-3 py-2 text-xs leading-relaxed text-slate-400">
            Сначала откройте проект в панели «Проект» (Alt+1).
          </div>
        ) : loading ? (
          <div className="px-3 py-2 text-xs text-slate-400">Загрузка сессий…</div>
        ) : sessions.length === 0 ? (
          <div className="px-3 py-2 text-xs leading-relaxed text-slate-400">
            У этого проекта ещё нет AI-сессий. Нажмите «+», чтобы создать первую.
          </div>
        ) : (
          <ul className="flex flex-col">
            {sessions.map((session) => {
              const active = session.id === activeSessionId;
              const isCursor = session.id === cursorId;
              return (
                <li key={session.id} className="group relative">
                  <div
                    ref={(node) => {
                      if (node) rowRefs.current.set(session.id, node);
                      else rowRefs.current.delete(session.id);
                    }}
                    role="option"
                    aria-selected={isCursor}
                    onClick={() => openSession(session.id)}
                    title={session.title}
                    className={`flex w-full cursor-pointer select-none items-center gap-2 px-3 py-1.5 pr-8 text-left text-sm transition ${
                      isCursor
                        ? listFocused || speedSearch
                          ? 'bg-[#2e436e] text-white'
                          : 'bg-[#393b40] text-slate-100'
                        : active
                          ? 'bg-blue-600/20 text-slate-100'
                          : 'text-slate-300 hover:bg-white/5 hover:text-white'
                    }`}
                  >
                    {active && pending ? (
                      <Loader2 size={14} className="shrink-0 animate-spin text-blue-400" />
                    ) : (
                      <MessageSquare
                        size={14}
                        className={`shrink-0 ${
                          active || isCursor ? 'text-blue-400' : 'text-slate-500'
                        }`}
                      />
                    )}
                    <span className="min-w-0 flex-1 truncate">
                      {renderSessionTitle(session.title)}
                    </span>
                  </div>
                  <button
                    type="button"
                    title="Удалить сессию"
                    onClick={(event) => {
                      event.stopPropagation();
                      void remove(session.id);
                    }}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-500 opacity-0 transition hover:bg-white/10 hover:text-red-400 focus:opacity-100 group-hover:opacity-100"
                  >
                    <Trash2 size={13} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {activeProjectId && sessions.length > 0 && speedSearch && (
        <div
          data-session-speed-search="true"
          className="flex shrink-0 items-center gap-1.5 border-t border-blue-500/60 bg-[#2b2d30] px-2 py-1.5"
        >
          <Search size={13} className="shrink-0 text-blue-400" />
          <input
            ref={speedSearchInputRef}
            value={speedSearch.query}
            onChange={(event) => updateSpeedSearchQuery(event.target.value)}
            onKeyDown={handleSpeedSearchKeyDown}
            onBlur={(event) => {
              const next = event.relatedTarget as HTMLElement | null;
              if (!next || !next.closest('[data-session-speed-search="true"]')) {
                setSpeedSearch(null);
              }
            }}
            placeholder="Поиск по названию сессии…"
            className="min-w-0 flex-1 bg-transparent text-xs text-slate-100 outline-none placeholder:text-slate-500"
          />
          <span className="shrink-0 text-[10px] tabular-nums text-slate-500">
            {speedSearch.query.trim()
              ? speedSearchMatches.length > 0
                ? `${activeSpeedSearchIndex + 1}/${speedSearchMatches.length}`
                : 'нет'
              : ''}
          </span>
          <button
            type="button"
            title="Очистить и закрыть (Esc)"
            aria-label="Закрыть поиск"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => closeSpeedSearch()}
            className="rounded p-0.5 text-slate-500 transition hover:bg-white/10 hover:text-white"
          >
            <X size={12} />
          </button>
        </div>
      )}

      <div className="shrink-0 border-t border-black/30 px-3 py-2 text-[11px] leading-relaxed text-slate-500">
        <div>↑/↓, PageUp/PageDown — выбор, Enter — открыть, Esc — поиск</div>
        <div className="mt-1">
          Сессии запускаются через OpenCode harness в корне открытого проекта.
        </div>
      </div>
    </div>
  );
}
