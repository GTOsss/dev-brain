import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  Check,
  FileText,
  GitBranch,
  ListTodo,
  Loader2,
  Mail,
  MailOpen,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { getListPageStep, getPageTargetIndex } from '@/shared/ui/listKeyboard';
import { taskIdFromChip } from '@/shared/specPaths';
import { useProjectsStore } from '@/modules/projects';
import { isRuntimeApplyInProgress, useRuntimeStore } from '@/modules/runtime/store';
import { useSessionsStore } from '@/modules/sessions/store';
import { describeSession } from '../sessionPresentation';
import { requestSessionContentFocus } from '../sessionFocus';
import {
  getSessionDraftsVersion,
  hasSessionDraft,
  subscribeSessionDrafts,
} from '../drafts';
import { SessionChips } from './SessionChips';
import { SessionDeleteConfirmDialog } from './SessionDeleteConfirmDialog';
import { SessionPreview } from './SessionPreview';
import { AiSessionsViewSwitcher } from './AiSessionsViewSwitcher';
import { useWorkspaceStore } from '@/modules/workspace/store';
import {
  filterSessionsByView,
  isSessionBusyNow,
} from '../sessionAttention';
import type { AiSessionsViewMode } from '../view';
import { useTasksStore } from '@/modules/tasks/store';
import {
  findExecutingTaskForSession,
  findWorktreeDoneTaskForSession,
  openTaskById,
} from '@/modules/tasks/openTask';

interface SpeedSearchState {
  query: string;
  matchIndex: number;
}

interface SessionContextMenuState {
  x: number;
  y: number;
  sessionIds: string[];
}

export function AiSessionsPanel() {
  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const {
    sessions,
    activeSessionId,
    pending,
    busySessionIds,
    loading,
    connectionState,
    connectionError,
    actionError,
    clearActionError,
    create,
    remove,
    select,
    setSessionsUnread,
  } = useSessionsStore();
  const aiSessionsView = useWorkspaceStore((s) => s.aiSessionsView);
  const setAiSessionsView = useWorkspaceStore((s) => s.setAiSessionsView);
  const cycleAiSessionsView = useWorkspaceStore((s) => s.cycleAiSessionsView);
  const attentionContext = useMemo(
    () => ({ activeSessionId, pending, busySessionIds }),
    [activeSessionId, pending, busySessionIds],
  );
  const visibleSessions = useMemo(
    () => filterSessionsByView(sessions, aiSessionsView, attentionContext),
    [sessions, aiSessionsView, attentionContext],
  );
  const runtimeApplyInProgress = useRuntimeStore(isRuntimeApplyInProgress);
  const showConnectionBanner =
    connectionState !== 'connected' &&
    Boolean(connectionError) &&
    !runtimeApplyInProgress;
  // Адресный показ actionError в панели: мерж показывается у бейджа/в ленте,
  // ошибки worktree — в композере, ошибки активной сессии — в ленте чата.
  const showPanelActionError =
    actionError &&
    actionError.scope !== 'merge' &&
    actionError.scope !== 'worktree' &&
    !(
      actionError.scope === 'session' &&
      actionError.sessionId &&
      actionError.sessionId === activeSessionId
    )
      ? actionError
      : null;
  const tasks = useTasksStore((state) => state.tasks);
  const draftsVersion = useSyncExternalStore(
    subscribeSessionDrafts,
    getSessionDraftsVersion,
    getSessionDraftsVersion,
  );
  const draftSessionIds = useMemo(() => {
    const ids = new Set<string>();
    for (const session of sessions) {
      if (hasSessionDraft(session.id)) ids.add(session.id);
    }
    return ids;
  }, [sessions, draftsVersion]);

  const [cursorId, setCursorId] = useState<string | null>(activeSessionId);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [selectionAnchorId, setSelectionAnchorId] = useState<string | null>(null);
  const [listFocused, setListFocused] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [previewRect, setPreviewRect] = useState<DOMRect | null>(null);
  const [speedSearch, setSpeedSearch] = useState<SpeedSearchState | null>(null);
  const [contextMenu, setContextMenu] = useState<SessionContextMenuState | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{
    ids: string[];
    clearSelection: boolean;
  } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const deleteInFlightRef = useRef(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const speedSearchInputRef = useRef<HTMLInputElement | null>(null);
  const speedSearchOpen = speedSearch !== null;

  useEffect(() => {
    setCursorId(activeSessionId);
  }, [activeSessionId]);

  useEffect(() => {
    setCursorId((previous) => {
      if (previous && visibleSessions.some((session) => session.id === previous)) {
        return previous;
      }
      if (
        activeSessionId &&
        visibleSessions.some((session) => session.id === activeSessionId)
      ) {
        return activeSessionId;
      }
      return visibleSessions[0]?.id ?? null;
    });
  }, [visibleSessions, activeSessionId]);

  useEffect(() => {
    if (!cursorId) return;
    rowRefs.current.get(cursorId)?.scrollIntoView({ block: 'nearest' });
  }, [cursorId]);

  useEffect(() => {
    setSelectedIds((previous) => {
      if (previous.size === 0) return previous;
      const next = new Set<string>();
      for (const session of visibleSessions) {
        if (previous.has(session.id)) next.add(session.id);
      }
      return next.size === previous.size ? previous : next;
    });
    setSelectionAnchorId((previous) => {
      if (!previous) return previous;
      return visibleSessions.some((session) => session.id === previous)
        ? previous
        : null;
    });
  }, [visibleSessions]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setContextMenu(null);
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!contextMenu) return;
    if (
      contextMenu.sessionIds.some((id) =>
        visibleSessions.some((session) => session.id === id),
      )
    ) {
      return;
    }
    setContextMenu(null);
  }, [contextMenu, visibleSessions]);

  useEffect(() => {
    if (!pendingDelete || deleteBusy) return;
    if (pendingDelete.ids.some((id) => sessions.some((session) => session.id === id))) {
      return;
    }
    setPendingDelete(null);
  }, [pendingDelete, sessions, deleteBusy]);

  useEffect(() => {
    if (!speedSearchOpen) return;
    const input = speedSearchInputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    const length = input.value.length;
    input.setSelectionRange(length, length);
  }, [speedSearchOpen]);

  // Preview-тултип справа: при наведении мышью или выборе через стрелку/поиск.
  const previewId = hoveredId ?? (listFocused || speedSearchOpen ? cursorId : null);

  useEffect(() => {
    if (!previewId) {
      setPreviewRect(null);
      return;
    }
    const updateRect = () => {
      const row = rowRefs.current.get(previewId);
      if (!row) {
        setPreviewRect(null);
        return;
      }
      const next = row.getBoundingClientRect();
      setPreviewRect((previous) =>
        previous &&
        previous.left === next.left &&
        previous.top === next.top &&
        previous.right === next.right &&
        previous.bottom === next.bottom
          ? previous
          : next,
      );
    };
    updateRect();
    const list = listRef.current;
    list?.addEventListener('scroll', updateRect, { passive: true });
    window.addEventListener('resize', updateRect);
    return () => {
      list?.removeEventListener('scroll', updateRect);
      window.removeEventListener('resize', updateRect);
    };
  }, [previewId, visibleSessions]);

  const speedSearchMatches = useMemo(() => {
    const query = speedSearch?.query.trim().toLowerCase() ?? '';
    if (!query) return [];
    return visibleSessions.filter((session) =>
      session.title.toLowerCase().includes(query),
    );
  }, [visibleSessions, speedSearch?.query]);

  const findSpeedSearchMatches = (query: string) => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    return visibleSessions.filter((session) =>
      session.title.toLowerCase().includes(needle),
    );
  };

  const startSpeedSearch = (initialKey: string) => {
    const matches = findSpeedSearchMatches(initialKey);
    let matchIndex = 0;
    if (cursorId) {
      const currentMatch = matches.findIndex((session) => session.id === cursorId);
      if (currentMatch >= 0) {
        matchIndex = currentMatch;
      } else {
        const cursorIndex = visibleSessions.findIndex(
          (session) => session.id === cursorId,
        );
        const after = matches.findIndex(
          (session) =>
            visibleSessions.findIndex((item) => item.id === session.id) > cursorIndex,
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
    setSelectedIds(new Set([id]));
    setSelectionAnchorId(id);
    void select(id);
    requestSessionContentFocus(id);
  };

  const getRangeIds = (fromId: string, toId: string): string[] => {
    const fromIndex = visibleSessions.findIndex((session) => session.id === fromId);
    const toIndex = visibleSessions.findIndex((session) => session.id === toId);
    if (fromIndex < 0 || toIndex < 0) return [];
    const start = Math.min(fromIndex, toIndex);
    const end = Math.max(fromIndex, toIndex);
    return visibleSessions.slice(start, end + 1).map((session) => session.id);
  };

  const selectRangeTo = (targetId: string, anchorId: string | null) => {
    const anchor =
      anchorId && visibleSessions.some((session) => session.id === anchorId)
        ? anchorId
        : cursorId && visibleSessions.some((session) => session.id === cursorId)
          ? cursorId
          : targetId;
    setSelectedIds(new Set(getRangeIds(anchor, targetId)));
    setSelectionAnchorId(anchor);
  };

  const performDeleteSessions = async (
    ids: string[],
    options?: { clearSelection?: boolean },
  ) => {
    const unique = new Set(ids);
    const existing = sessions
      .filter((session) => unique.has(session.id))
      .map((session) => session.id);
    if (existing.length === 0) return;
    if (options?.clearSelection) {
      setSelectedIds(new Set());
      setSelectionAnchorId(null);
    } else {
      const deleted = new Set(existing);
      setSelectedIds((previous) => {
        if (previous.size === 0) return previous;
        const next = new Set(previous);
        for (const id of deleted) next.delete(id);
        return next.size === previous.size ? previous : next;
      });
    }
    for (const id of existing) {
      await remove(id);
    }
  };

  const requestDeleteSessions = (
    ids: string[],
    options?: { clearSelection?: boolean },
  ) => {
    const unique = new Set(ids);
    const existing = visibleSessions.filter((session) => unique.has(session.id));
    if (existing.length === 0) return;
    // Удаление из списка всегда идёт через модальное подтверждение до любых изменений
    // выбора и списка; предупреждение про worktree встроено в ту же модалку.
    setPendingDelete({
      ids: existing.map((session) => session.id),
      clearSelection: options?.clearSelection === true,
    });
  };

  const confirmPendingDelete = async () => {
    const pending = pendingDelete;
    if (!pending || deleteBusy || deleteInFlightRef.current) return;
    deleteInFlightRef.current = true;
    setDeleteBusy(true);
    try {
      await performDeleteSessions(pending.ids, {
        clearSelection: pending.clearSelection,
      });
    } finally {
      deleteInFlightRef.current = false;
      setDeleteBusy(false);
      setPendingDelete(null);
    }
  };

  const resolveContextTaskId = (session: (typeof sessions)[number]): string | null => {
    const presentation = describeSession(session);
    const originTaskId =
      presentation.taskChips
        .map((chip) => taskIdFromChip(chip))
        .find((id): id is string => Boolean(id)) ?? null;
    if (originTaskId) return originTaskId;
    const executing = findExecutingTaskForSession(tasks, session.id);
    if (executing) return executing.id;
    const worktreeDone = findWorktreeDoneTaskForSession(tasks, session.id);
    return worktreeDone?.id ?? null;
  };

  const openContextMenuAt = (x: number, y: number, sessionIds: string[]) => {
    const ids = sessionIds.filter((id) =>
      visibleSessions.some((session) => session.id === id),
    );
    if (ids.length === 0) return;
    const menuWidth = 216;
    const menuHeight = 128;
    setContextMenu({
      x: Math.max(4, Math.min(x, window.innerWidth - menuWidth - 4)),
      y: Math.max(4, Math.min(y, window.innerHeight - menuHeight - 4)),
      sessionIds: ids,
    });
  };

  const handleRowContextMenu = (
    event: ReactMouseEvent<HTMLDivElement>,
    sessionId: string,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    setCursorId(sessionId);
    let ids: string[];
    if (selectedIds.has(sessionId)) {
      ids = [...selectedIds];
    } else {
      ids = [sessionId];
      setSelectedIds(new Set([sessionId]));
      setSelectionAnchorId(sessionId);
    }
    openContextMenuAt(event.clientX, event.clientY, ids);
  };

  const handleRowClick = (
    event: ReactMouseEvent<HTMLDivElement>,
    sessionId: string,
  ) => {
    if (event.shiftKey) {
      event.preventDefault();
      setCursorId(sessionId);
      selectRangeTo(sessionId, selectionAnchorId);
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      setCursorId(sessionId);
      setSelectedIds((previous) => {
        const next = new Set(previous);
        if (next.has(sessionId)) next.delete(sessionId);
        else next.add(sessionId);
        return next;
      });
      setSelectionAnchorId(sessionId);
      return;
    }
    openSession(sessionId);
  };

  const handlePanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const isMod = event.ctrlKey || event.metaKey;
    if (
      !event.altKey ||
      isMod ||
      event.shiftKey ||
      event.nativeEvent.getModifierState('AltGraph')
    ) {
      return;
    }
    const isLeft = event.code === 'ArrowLeft' || event.key === 'ArrowLeft';
    const isRight = event.code === 'ArrowRight' || event.key === 'ArrowRight';
    if (!isLeft && !isRight) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    cycleAiSessionsView(isRight ? 'next' : 'prev');
  };

  const handleViewChange = (view: AiSessionsViewMode) => {
    setAiSessionsView(view);
    listRef.current?.focus({ preventScroll: true });
  };

  const handleListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (visibleSessions.length === 0) return;
    const key = event.key;
    const currentIndex = cursorId
      ? visibleSessions.findIndex((s) => s.id === cursorId)
      : -1;
    const modifier = event.ctrlKey || event.metaKey;

    if (
      key === 'ContextMenu' ||
      event.code === 'ContextMenu' ||
      (event.shiftKey && key === 'F10')
    ) {
      event.preventDefault();
      event.stopPropagation();
      const ids =
        selectedIds.size > 0
          ? [...selectedIds]
          : cursorId
            ? [cursorId]
            : [visibleSessions[0].id];
      const targetId =
        cursorId && ids.includes(cursorId) ? cursorId : ids[0];
      const rect = rowRefs.current.get(targetId)?.getBoundingClientRect();
      openContextMenuAt(
        rect ? rect.left + 28 : 300,
        rect ? rect.bottom : 120,
        ids,
      );
      return;
    }

    if (
      key === 'ArrowDown' ||
      key === 'ArrowUp' ||
      key === 'PageDown' ||
      key === 'PageUp' ||
      key === 'Home' ||
      key === 'End'
    ) {
      if (event.altKey) return;
      event.preventDefault();
      let nextIndex = 0;
      if (key === 'Home') nextIndex = 0;
      else if (key === 'End') nextIndex = visibleSessions.length - 1;
      else if (key === 'PageDown' || key === 'PageUp') {
        const referenceRow = cursorId
          ? rowRefs.current.get(cursorId)
          : visibleSessions[0]
            ? rowRefs.current.get(visibleSessions[0].id)
            : null;
        const pageStep = getListPageStep(listRef.current, referenceRow);
        nextIndex = getPageTargetIndex(
          key === 'PageDown' ? 'down' : 'up',
          currentIndex,
          visibleSessions.length,
          pageStep,
        );
      } else if (currentIndex < 0) {
        nextIndex = key === 'ArrowDown' ? 0 : visibleSessions.length - 1;
      } else {
        const delta = key === 'ArrowDown' ? 1 : -1;
        nextIndex = Math.min(
          visibleSessions.length - 1,
          Math.max(0, currentIndex + delta),
        );
      }
      const target = visibleSessions[nextIndex];
      if (!target) return;
      setCursorId(target.id);
      if (event.shiftKey) {
        selectRangeTo(target.id, selectionAnchorId);
      } else if (!modifier) {
        setSelectedIds(new Set([target.id]));
        setSelectionAnchorId(target.id);
      }
      return;
    }

    if (key === ' ' && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      const target =
        visibleSessions.find((session) => session.id === cursorId) ??
        visibleSessions[0];
      if (!target) return;
      if (modifier) {
        setSelectedIds((previous) => {
          const next = new Set(previous);
          if (next.has(target.id)) next.delete(target.id);
          else next.add(target.id);
          return next;
        });
      } else {
        setSelectedIds((previous) =>
          previous.size === 1 && previous.has(target.id)
            ? new Set()
            : new Set([target.id]),
        );
      }
      setSelectionAnchorId(target.id);
      const next = visibleSessions[currentIndex + 1];
      if (next) setCursorId(next.id);
      return;
    }

    if (
      (key === 'Delete' || event.code === 'Delete') &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey
    ) {
      event.preventDefault();
      event.stopPropagation();
      const ids =
        selectedIds.size > 0
          ? [...selectedIds]
          : cursorId
            ? [cursorId]
            : [];
      requestDeleteSessions(ids, { clearSelection: true });
      return;
    }

    if (
      (event.code === 'KeyA' || key.toLowerCase() === 'a' || key.toLowerCase() === 'ф') &&
      modifier &&
      !event.shiftKey &&
      !event.altKey
    ) {
      event.preventDefault();
      setSelectedIds(new Set(visibleSessions.map((session) => session.id)));
      setSelectionAnchorId(cursorId ?? visibleSessions[0]?.id ?? null);
      return;
    }

    if (key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      if (selectedIds.size > 0) {
        event.preventDefault();
        event.stopPropagation();
        setSelectedIds(new Set());
        setSelectionAnchorId(null);
      }
      return;
    }

    if (key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      const target =
        visibleSessions.find((session) => session.id === cursorId) ??
        visibleSessions[0];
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

  const previewSession = previewId
    ? visibleSessions.find((session) => session.id === previewId) ?? null
    : null;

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
    <div
      data-ai-sessions-panel="true"
      data-ai-sessions-view={aiSessionsView}
      onKeyDown={handlePanelKeyDown}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="flex h-9 shrink-0 items-center justify-between px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
        <span className="flex min-w-0 items-center gap-1.5">
          <span>AI-сессии</span>
          {activeProjectId && !loading && (
            <span
              data-ai-sessions-count="true"
              title={`Показано сессий: ${visibleSessions.length}`}
              className="rounded bg-white/5 px-1 text-[10px] font-medium leading-4 tabular-nums text-slate-400"
            >
              {visibleSessions.length}
            </span>
          )}
        </span>
        <button
          type="button"
          title="Новая AI-сессия (Ctrl+Alt+N)"
          disabled={!activeProjectId || loading}
          onClick={() => {
            if (!activeProjectId) return;
            void create(activeProjectId).then((created) => {
              if (!created) requestSessionContentFocus();
            });
          }}
          className="rounded p-1 text-slate-300 transition hover:bg-white/10 hover:text-white disabled:cursor-default disabled:opacity-40"
        >
          <Plus size={15} />
        </button>
      </div>

      <AiSessionsViewSwitcher
        value={aiSessionsView}
        onChange={handleViewChange}
        className="mx-2 mb-1 shrink-0 rounded-md border border-black/30 bg-[#26282c] px-1 py-0.5"
      />

      {showConnectionBanner && (
        <div
          data-sessions-connection-state={connectionState}
          role="status"
          className="mx-3 mb-2 flex shrink-0 items-center gap-1.5 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] leading-snug text-amber-200"
        >
          <Loader2 size={11} className="shrink-0 animate-spin" />
          <span className="min-w-0 break-words">
            {connectionState === 'reconnecting'
              ? 'Переподключение к серверу…'
              : connectionError}
          </span>
        </div>
      )}

      {showPanelActionError && (
        <div
          data-sessions-action-error="true"
          data-sessions-action-error-scope={showPanelActionError.scope}
          className="mx-3 mb-2 flex shrink-0 items-start gap-1.5 rounded-md border border-red-500/40 bg-red-950/30 px-2 py-1 text-xs leading-snug text-red-300"
        >
          <span className="min-w-0 flex-1 break-words">{showPanelActionError.message}</span>
          <button
            type="button"
            title="Закрыть ошибку"
            aria-label="Закрыть ошибку"
            onClick={() => clearActionError()}
            className="shrink-0 rounded p-0.5 text-red-300/80 transition hover:bg-white/10 hover:text-red-200"
          >
            <X size={11} />
          </button>
        </div>
      )}

      <div
        ref={listRef}
        data-session-list="true"
        role="listbox"
        aria-label="Список AI-сессий"
        aria-multiselectable="true"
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
        ) : visibleSessions.length === 0 ? (
          <div
            data-ai-sessions-empty={aiSessionsView}
            className="px-3 py-2 text-xs leading-relaxed text-slate-400"
          >
            {aiSessionsView === 'attention'
              ? 'Нет сессий, требующих внимания.'
              : aiSessionsView === 'archive'
                ? 'Архив пуст.'
                : 'Нет сессий для отображения.'}
          </div>
        ) : (
          <ul className="flex flex-col gap-1 px-1 py-0.5">
            {visibleSessions.map((session) => {
              const active = session.id === activeSessionId;
              const isCursor = session.id === cursorId;
              const isSelected = selectedIds.has(session.id);
              const busy = isSessionBusyNow(session.id, attentionContext);
              const presentation = describeSession(session);
              const displayTitle = presentation.title;
              const unread = presentation.unread;
              const hasDraft = draftSessionIds.has(session.id);
              // Приглушаем только обычные прочитанные сессии: выполняющиеся, новые/пустые,
              // с черновиком и с незамёрженной (или потерянной) веткой остаются яркими.
              const dimmed =
                !unread &&
                !busy &&
                !hasDraft &&
                !presentation.emptyChat &&
                !presentation.worktreeActive &&
                !presentation.worktreeMissing;
              const executingTask = findExecutingTaskForSession(tasks, session.id);
              const executingTaskId = executingTask?.id ?? null;
              const executingTaskInChips =
                executingTaskId !== null &&
                presentation.taskChips.some(
                  (chip) => taskIdFromChip(chip) === executingTaskId,
                );
              const worktreeDoneTask = findWorktreeDoneTaskForSession(tasks, session.id);
              const worktreeDoneTaskInChips =
                worktreeDoneTask !== null &&
                presentation.taskChips.some(
                  (chip) => taskIdFromChip(chip) === worktreeDoneTask.id,
                );
              return (
                <li
                  key={session.id}
                  className="group relative"
                  onMouseEnter={() => setHoveredId(session.id)}
                  onMouseLeave={() =>
                    setHoveredId((previous) => (previous === session.id ? null : previous))
                  }
                >
                  <div
                    ref={(node) => {
                      if (node) rowRefs.current.set(session.id, node);
                      else rowRefs.current.delete(session.id);
                    }}
                    role="option"
                    aria-selected={isSelected}
                    aria-label={session.title}
                    data-session-selected={isSelected ? 'true' : undefined}
                    data-session-cursor={isCursor ? 'true' : undefined}
                    data-session-unread={unread ? 'true' : 'false'}
                    data-session-kinds={presentation.dots.map((dot) => dot.kind).join(' ') || undefined}
                    data-session-executing-task={executingTask?.id ?? undefined}
                    onClick={(event) => handleRowClick(event, session.id)}
                    onContextMenu={(event) => handleRowContextMenu(event, session.id)}
                    className={`flex w-full cursor-pointer select-none items-start gap-1.5 rounded-md border px-1.5 py-1 text-left text-sm shadow-sm transition ${
                      isCursor
                        ? listFocused || speedSearch
                          ? 'border-blue-400/60 bg-[#2e436e] text-white'
                          : 'border-white/10 bg-[#393b40] text-slate-100'
                        : isSelected
                          ? 'border-blue-400/50 bg-blue-600/30 text-white'
                          : active
                            ? 'border-blue-500/35 bg-blue-600/20 text-slate-100'
                            : unread
                              ? 'border-white/[0.07] bg-[#303338] text-slate-200 hover:border-white/15 hover:bg-[#34383e] hover:text-white'
                              : 'border-white/[0.07] bg-[#303338] text-slate-300 hover:border-white/15 hover:bg-[#34383e] hover:text-slate-100'
                    }`}
                  >
                    <div
                      data-session-row-content="true"
                      className={`flex w-full min-w-0 items-start gap-1.5 ${
                        dimmed ? 'opacity-60' : ''
                      }`}
                      >
                      <span
                        aria-hidden={unread ? undefined : true}
                        className="mt-[5px] flex h-3 w-2 shrink-0 items-center justify-center"
                      >
                        {unread && (
                          <span
                            data-session-unread-indicator="true"
                            role="img"
                            title="Непрочитанная сессия"
                            aria-label="Непрочитанная сессия"
                            className="h-2 w-2 shrink-0 rounded-full bg-blue-400 shadow-[0_0_0_2px_rgba(96,165,250,0.25)]"
                          />
                        )}
                      </span>
                      <div className="flex min-w-0 flex-1 items-start gap-1.5">
                        {hasDraft && (
                          <span
                            data-session-draft="true"
                            title="В чате есть неотправленный черновик"
                            className="mt-[2px] shrink-0 rounded border border-amber-500/50 bg-amber-500/15 px-1 py-0.5 text-[9px] font-semibold leading-none tracking-wide text-amber-300"
                          >
                            draft
                          </span>
                        )}
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        {displayTitle && (
                          <span
                            className={`min-w-0 truncate ${
                              unread ? 'font-semibold text-slate-100' : ''
                            }`}
                          >
                            {renderSessionTitle(displayTitle)}
                          </span>
                        )}
                        <SessionChips
                          chips={presentation.chips}
                          executingTaskId={executingTaskId}
                          executingTaskTitle={executingTask?.title}
                        />
                        {executingTask && !executingTaskInChips && (
                          <span
                            data-session-executing-task={executingTask.id}
                            title={`Выполняет задачу «${
                              executingTask.title || executingTask.id
                            }» (${executingTask.id}).`}
                            className="inline-flex min-w-0 items-center gap-1 self-start rounded border border-sky-500/50 bg-sky-950/40 px-1 py-0.5 text-[10px] leading-tight text-sky-200"
                          >
                            <ListTodo size={10} className="shrink-0" />
                            <span className="truncate">
                              Выполняет: {executingTask.title || executingTask.id}
                            </span>
                          </span>
                        )}
                        {worktreeDoneTask && !worktreeDoneTaskInChips && (
                          <span
                            data-session-worktree-done-task={worktreeDoneTask.id}
                            data-task-worktree-done="true"
                            data-task-worktree-done-session={session.id}
                            title={`Готово в отдельной ветке${
                              worktreeDoneTask.worktreeDone?.branch
                                ? ` ${worktreeDoneTask.worktreeDone.branch}`
                                : ''
                            }: задача «${
                              worktreeDoneTask.title || worktreeDoneTask.id
                            }» (${worktreeDoneTask.id}) отмечена done в worktree. Ветка ещё не вмержена.`}
                            className="inline-flex min-w-0 items-center gap-1 self-start rounded border border-emerald-500/50 bg-violet-950/40 px-1 py-0.5 text-[10px] leading-tight text-emerald-200"
                          >
                            <GitBranch size={10} className="shrink-0 text-violet-300" />
                            <Check size={9} className="shrink-0 text-emerald-300" />
                            <span className="truncate">
                              Готово в ветке: {worktreeDoneTask.title || worktreeDoneTask.id}
                            </span>
                          </span>
                        )}
                        {presentation.preparation && (
                          <span
                            data-session-preparation="true"
                            title="Сессия помечена как подготовка к работе: не выполняет задачу и не меняет код проекта — актуализирует задачу (и при необходимости спецификацию) или помогает изучить/перепроверить выполненную задачу и ответить на вопрос по ней."
                            className="inline-flex min-w-0 items-center gap-1 text-[10px] leading-tight text-teal-300"
                          >
                            <FileText size={10} className="shrink-0" />
                            <span className="truncate">подготовка к работе</span>
                          </span>
                        )}
                        {presentation.worktree && (
                          <span
                            data-session-worktree={
                              presentation.worktreeActive
                                ? 'active'
                                : presentation.worktreeMissing
                                  ? 'missing'
                                  : 'merged'
                            }
                            title={`Отдельная ветка: ${presentation.worktree.branch}${
                              presentation.worktree.baseBranch
                                ? ` (от ${presentation.worktree.baseBranch})`
                                : ''
                            }${
                              presentation.worktreeActive
                                ? ' — не вмержена обратно в основную ветку'
                                : presentation.worktreeMissing
                                  ? ' — ветка/worktree не найдены (возможно, удалены вручную)'
                                  : ' — вмержена обратно squash-коммитом'
                            }. ${
                              presentation.worktreeOrigin === 'task'
                                ? `Режим включён задачей «${
                                    presentation.worktree.taskTitle ||
                                    presentation.worktree.taskId
                                  }» (${presentation.worktree.taskId}, флаг «Отдельная ветка»).`
                                : 'Режим включён вручную в композере.'
                            }`}
                            className={`inline-flex min-w-0 items-center gap-1 text-[10px] leading-tight ${
                              presentation.worktreeActive
                                ? 'text-violet-300'
                                : presentation.worktreeMissing
                                  ? 'text-rose-300'
                                  : 'text-slate-500'
                            }`}
                          >
                            <GitBranch size={10} className="shrink-0" />
                            <span className="truncate font-mono">
                              {presentation.worktree.branch}
                            </span>
                            <span className="shrink-0">
                              {presentation.worktreeActive
                                ? '· не вмержена'
                                : presentation.worktreeMissing
                                  ? '· ветка потеряна'
                                  : '· вмержена'}
                            </span>
                            <span
                              data-session-worktree-origin={
                                presentation.worktreeOrigin ?? undefined
                              }
                              title={
                                presentation.worktreeOrigin === 'task'
                                  ? `Задача ${
                                      presentation.worktree.taskTitle ||
                                      presentation.worktree.taskId
                                    } (${presentation.worktree.taskId}) включила отдельную ветку`
                                  : 'Отдельная ветка включена вручную'
                              }
                              className="max-w-[110px] shrink-0 truncate opacity-80"
                            >
                              {presentation.worktreeOrigin === 'task'
                                ? `· ${
                                    presentation.worktree.taskTitle ||
                                    presentation.worktree.taskId
                                  }`
                                : '· вручную'}
                            </span>
                          </span>
                        )}
                      </div>
                      </div>
                      <span
                        className="mt-[7px] flex w-4 shrink-0 items-center justify-center"
                        aria-label={presentation.dots.map((dot) => dot.label).join(', ')}
                      >
                        {busy ? (
                          <Loader2
                            size={13}
                            className="shrink-0 animate-spin text-blue-400"
                          />
                        ) : (
                          <span className="flex items-center justify-end gap-[3px]">
                            {presentation.dots.map((dot) => (
                              <span
                                key={dot.kind}
                                data-session-dot={dot.kind}
                                className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot.colorClass}`}
                              />
                            ))}
                          </span>
                        )}
                      </span>
                    </div>
                  </div>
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

      {contextMenu && (() => {
        const targets = visibleSessions.filter((session) =>
          contextMenu.sessionIds.includes(session.id),
        );
        if (targets.length === 0) return null;
        const hasUnread = targets.some((session) => session.unread === true);
        const hasRead = targets.some((session) => session.unread !== true);
        const singleTarget = targets.length === 1 ? targets[0] : null;
        const contextTaskId = singleTarget ? resolveContextTaskId(singleTarget) : null;
        const contextTask = contextTaskId
          ? tasks.find((task) => task.id === contextTaskId) ?? null
          : null;
        return (
          <div
            data-session-context-menu="true"
            role="menu"
            aria-label="Действия с AI-сессиями"
            className="fixed z-[140] w-52 rounded-lg border border-slate-700 bg-[#2b2d30] p-1 shadow-2xl"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onMouseDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
          >
            {contextTaskId && singleTarget && (
              <button
                type="button"
                role="menuitem"
                data-session-context-action="open-task"
                title={
                  contextTask
                    ? `Открыть задачу «${contextTask.title || contextTask.id}» (${contextTaskId})`
                    : `Открыть задачу ${contextTaskId}`
                }
                onClick={() => {
                  setContextMenu(null);
                  openTaskById(contextTaskId);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-slate-200 transition hover:bg-white/10"
              >
                <ListTodo size={12} />
                Открыть задачу
              </button>
            )}
            {hasRead && (
              <button
                type="button"
                role="menuitem"
                data-session-context-action="mark-unread"
                onClick={() => {
                  const ids = contextMenu.sessionIds;
                  setContextMenu(null);
                  void setSessionsUnread(ids, true);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-slate-200 transition hover:bg-white/10"
              >
                <Mail size={12} />
                Пометить непрочитанной
              </button>
            )}
            {hasUnread && (
              <button
                type="button"
                role="menuitem"
                data-session-context-action="mark-read"
                onClick={() => {
                  const ids = contextMenu.sessionIds;
                  setContextMenu(null);
                  void setSessionsUnread(ids, false);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-slate-200 transition hover:bg-white/10"
              >
                <MailOpen size={12} />
                Пометить прочитанной
              </button>
            )}
          </div>
        );
      })()}

      {pendingDelete &&
        (() => {
          const pendingTargets = sessions.filter((session) =>
            pendingDelete.ids.includes(session.id),
          );
          if (pendingTargets.length === 0) return null;
          return (
            <SessionDeleteConfirmDialog
              targets={pendingTargets}
              busy={deleteBusy}
              onCancel={() => {
                if (deleteBusy) return;
                setPendingDelete(null);
              }}
              onConfirm={() => void confirmPendingDelete()}
            />
          );
        })()}

      {previewSession && previewRect && (
        <SessionPreview
          session={previewSession}
          presentation={describeSession(previewSession)}
          anchorRect={previewRect}
        />
      )}
    </div>
  );
}
