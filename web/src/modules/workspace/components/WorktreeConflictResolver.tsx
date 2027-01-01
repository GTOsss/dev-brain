import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  GitMerge,
  Loader2,
  RotateCcw,
  X,
} from 'lucide-react';
import { useSessionsStore } from '@/modules/sessions';
import {
  blockSignature,
  parseConflictBlocks,
  type ParsedConflictBlock,
} from '@/modules/sessions/conflictMarkers';
import type {
  WorktreeConflictFileDetails,
  WorktreeConflictFileSummary,
  WorktreeConflictSide,
  WorktreeConflictSummary,
} from '@/shared/types';
import {
  WorktreeConflictPanes,
  type ConflictChangeSource,
  type WorktreeConflictPanesHandle,
} from './WorktreeConflictPanes';
import { WorktreeConflictConfirmDialog } from './WorktreeConflictConfirmDialog';

interface WorktreeConflictResolverProps {
  sessionId: string;
  conflict: WorktreeConflictSummary;
}

function conflictTypeLabel(type: WorktreeConflictFileDetails['conflictType']): string {
  switch (type) {
    case 'add/add':
      return 'добавлен в обеих';
    case 'modify/delete':
      return 'изменён / удалён';
    case 'delete/modify':
      return 'удалён / изменён';
    case 'binary':
      return 'бинарный';
    default:
      return 'текстовый';
  }
}

function isDeletedConflictType(type: WorktreeConflictFileDetails['conflictType']): boolean {
  return type === 'modify/delete' || type === 'delete/modify';
}

function fileIsEditableText(file: WorktreeConflictFileDetails | null): boolean {
  if (!file) return false;
  if (file.autoMerged) return false;
  return !file.binary && !isDeletedConflictType(file.conflictType);
}

function summarizeResolvedChoice(file: WorktreeConflictFileDetails): string {
  if (file.draftDeleted) return 'файл удалён';
  if (file.resolvedChoice === 'ours') return 'выбрана текущая ветка';
  if (file.resolvedChoice === 'theirs') return 'выбрана вливаемая ветка';
  if (file.resolvedChoice === 'delete') return 'файл удалён';
  return 'разрешён';
}

export function WorktreeConflictResolver({
  sessionId,
  conflict,
}: WorktreeConflictResolverProps) {
  const conflictFile = useSessionsStore((s) => s.conflictFile);
  const conflictFileLoading = useSessionsStore((s) => s.conflictFileLoading);
  const conflictSaving = useSessionsStore((s) => s.conflictSaving);
  const conflictCompleting = useSessionsStore((s) => s.conflictCompleting);
  const conflictCanceling = useSessionsStore((s) => s.conflictCanceling);
  const conflictError = useSessionsStore((s) => s.conflictError);
  const loadWorktreeConflictFile = useSessionsStore((s) => s.loadWorktreeConflictFile);
  const saveWorktreeConflictFile = useSessionsStore((s) => s.saveWorktreeConflictFile);
  const completeWorktreeConflict = useSessionsStore((s) => s.completeWorktreeConflict);
  const cancelWorktreeConflict = useSessionsStore((s) => s.cancelWorktreeConflict);
  const restartWorktreeConflictMerge = useSessionsStore(
    (s) => s.restartWorktreeConflictMerge,
  );
  const acceptAllConflictFiles = useSessionsStore((s) => s.acceptAllConflictFiles);

  const conflictFiles = useMemo(
    () => conflict.files.filter((file) => !file.autoMerged),
    [conflict.files],
  );
  const autoMergedFiles = useMemo(
    () => conflict.files.filter((file) => file.autoMerged),
    [conflict.files],
  );
  const firstUnresolved =
    conflictFiles.find((file) => file.status !== 'resolved') ?? conflictFiles[0] ?? null;
  const [activePath, setActivePath] = useState<string | null>(firstUnresolved?.path ?? null);
  const activePathRef = useRef<string | null>(activePath);
  activePathRef.current = activePath;
  const [activeBlockIndex, setActiveBlockIndex] = useState(0);
  const [blocks, setBlocks] = useState<ParsedConflictBlock[]>([]);
  const [hasUnsaved, setHasUnsaved] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const panesRef = useRef<WorktreeConflictPanesHandle | null>(null);
  const pendingSaveRef = useRef<{
    path: string;
    value: string;
    resolved?: boolean;
  } | null>(null);
  const timerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const blockReplacementsRef = useRef<Map<string, string>>(new Map());
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const cancelInFlightRef = useRef(false);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const [pendingAcceptAllSide, setPendingAcceptAllSide] =
    useState<WorktreeConflictSide | null>(null);
  const [acceptAllBusy, setAcceptAllBusy] = useState(false);
  const acceptAllInFlightRef = useRef(false);

  const activeSummary: WorktreeConflictFileSummary | null =
    conflict.files.find((file) => file.path === activePath) ?? null;
  const activeDetails: WorktreeConflictFileDetails | null =
    conflictFile && conflictFile.path === activePath ? conflictFile : null;
  const editableText = fileIsEditableText(activeDetails);
  const allResolved =
    conflictFiles.length > 0 && conflictFiles.every((file) => file.status === 'resolved');

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const flushSave = useCallback(async (): Promise<void> => {
    clearTimer();
    const pending = pendingSaveRef.current;
    pendingSaveRef.current = null;
    if (!pending) return;
    try {
      const saved = await saveWorktreeConflictFile(sessionId, {
        path: pending.path,
        content: pending.value,
        ...(pending.resolved !== undefined ? { resolved: pending.resolved } : {}),
      });
      if (mountedRef.current) setHasUnsaved(false);
      if (saved) {
        // После явного разрешения в центре мог остаться текст с маркерами —
        // список блоков обновится из ответа сервера через conflictFile.
        const currentBlocks = parseConflictBlocks(saved.result ?? pending.value);
        if (
          pending.path === activePathRef.current &&
          saved.status === 'unresolved'
        ) {
          setBlocks(currentBlocks);
        }
      }
    } catch {
      pendingSaveRef.current = pending;
      if (mountedRef.current) setHasUnsaved(true);
    }
  }, [clearTimer, saveWorktreeConflictFile, sessionId]);

  const queueSave = useCallback(
    (path: string, value: string, options?: { resolved?: boolean; immediate?: boolean }) => {
      pendingSaveRef.current = { path, value, resolved: options?.resolved };
      setHasUnsaved(true);
      clearTimer();
      if (options?.immediate) {
        void flushSave();
      } else {
        timerRef.current = window.setTimeout(() => {
          void flushSave();
        }, 650);
      }
    },
    [clearTimer, flushSave],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimer();
      const pending = pendingSaveRef.current;
      pendingSaveRef.current = null;
      if (pending) {
        void useSessionsStore.getState().saveWorktreeConflictFile(sessionId, {
          path: pending.path,
          content: pending.value,
          ...(pending.resolved !== undefined ? { resolved: pending.resolved } : {}),
        }).catch(() => undefined);
      }
    };
  }, [clearTimer, sessionId]);

  // Загрузка выбранного файла при входе на экран и смене файла.
  useEffect(() => {
    if (!activePath) return;
    blockReplacementsRef.current = new Map();
    void loadWorktreeConflictFile(sessionId, activePath).catch(() => undefined);
  }, [activePath, loadWorktreeConflictFile, sessionId]);

  useEffect(() => {
    if (!conflictFile) return;
    if (conflictFile.path !== activePath) return;
    const parsed = parseConflictBlocks(conflictFile.result ?? '');
    setBlocks(parsed);
    setActiveBlockIndex(parsed.length > 0 ? 0 : -1);
  }, [activePath, conflictFile?.path]);

  // Если конфликт перечитан сервером (после сохранения/перезагрузки), синхронизируем блоки.
  useEffect(() => {
    if (!conflictFile || conflictFile.path !== activePath) return;
    if (!mountedRef.current) return;
    const parsed = parseConflictBlocks(conflictFile.result ?? '');
    setBlocks((previous) => {
      if (
        previous.length === parsed.length &&
        previous.every((block, index) => block.raw === parsed[index]?.raw)
      ) {
        return previous;
      }
      return parsed;
    });
  }, [conflictFile?.result, conflictFile?.path, activePath]);

  // Если выбранный файл исчез или уже не конфликтный — переключаемся на первый нерешённый.
  useEffect(() => {
    if (activePath && conflictFiles.some((file) => file.path === activePath)) return;
    const next = firstUnresolved;
    if (next) setActivePath(next.path);
  }, [activePath, conflictFiles, firstUnresolved]);

  const switchFile = useCallback(
    async (path: string) => {
      if (path === activePathRef.current) return;
      await flushSave();
      setActivePath(path);
    },
    [flushSave],
  );

  const handleActiveBlockChange = useCallback((index: number) => {
    setActiveBlockIndex(index);
  }, []);

  const handleResultChange = useCallback(
    (value: string, nextBlocks: ParsedConflictBlock[], source: ConflictChangeSource) => {
      const path = activePathRef.current;
      if (!path) return;
      if (source === 'sync') {
        setBlocks(nextBlocks);
        return;
      }
      setBlocks(nextBlocks);
      if (source === 'replace') {
        // Явные действия (принять всё / применить неконфликтные) сохраняют сами.
        return;
      }
      if (source === 'accept-block') {
        // Запоминаем решение блока для последующего «применить неконфликтные».
        if (nextBlocks.length > 0) {
          setActiveBlockIndex((previous) =>
            previous >= 0 ? Math.min(previous, nextBlocks.length - 1) : 0,
          );
        }
        const resolvedNow = nextBlocks.length === 0;
        if (resolvedNow) {
          queueSave(path, value, { resolved: true, immediate: true });
        } else {
          queueSave(path, value);
        }
        return;
      }
      queueSave(path, value);
    },
    [queueSave],
  );

  const activeBlocksCount = blocks.length;
  const displayConflictCount = conflictFiles.reduce((sum, file) => {
    if (file.path === activePath && editableText) {
      if (file.status === 'resolved' && blocks.length === 0) return sum;
      return sum + blocks.length;
    }
    if (file.status === 'resolved') return sum;
    return sum + (file.conflictCount ?? 0);
  }, 0);

  const revealBlock = useCallback(
    (index: number) => {
      if (blocks.length === 0) return;
      const wrapped = ((index % blocks.length) + blocks.length) % blocks.length;
      setActiveBlockIndex(wrapped);
      panesRef.current?.revealBlock(wrapped);
    },
    [blocks.length],
  );

  const saveFileResolution = useCallback(
    async (file: WorktreeConflictFileDetails, payload: {
      content?: string;
      deleted?: boolean;
      resolved?: boolean;
      choice?: WorktreeConflictSide | 'delete';
    }) => {
      clearTimer();
      pendingSaveRef.current = null;
      setHasUnsaved(false);
      await saveWorktreeConflictFile(sessionId, {
        path: file.path,
        ...payload,
      }).catch(() => undefined);
    },
    [clearTimer, saveWorktreeConflictFile, sessionId],
  );

  const applySideToFile = useCallback(
    async (file: WorktreeConflictFileDetails, side: WorktreeConflictSide) => {
      if (file.binary) {
        await saveFileResolution(file, { resolved: true, choice: side });
        return;
      }
      if (isDeletedConflictType(file.conflictType)) {
        const sideExists = side === 'ours' ? file.oursExists : file.theirsExists;
        if (sideExists) {
          const content = (side === 'ours' ? file.ours : file.theirs) ?? '';
          await saveFileResolution(file, { content, resolved: true });
        } else {
          await saveFileResolution(file, { deleted: true, resolved: true });
        }
        return;
      }
      const sideExists = side === 'ours' ? file.oursExists : file.theirsExists;
      if (!sideExists) {
        await saveFileResolution(file, { deleted: true, resolved: true });
        return;
      }
      const content = (side === 'ours' ? file.ours : file.theirs) ?? '';
      // Запоминаем решения всех текущих блоков, чтобы «неконфликтные» не вернули маркеры.
      for (const block of blocks) {
        blockReplacementsRef.current.set(
          blockSignature(block),
          side === 'ours' ? block.ours : block.theirs,
        );
      }
      panesRef.current?.replaceResult(content);
      setBlocks([]);
      setActiveBlockIndex(-1);
      await saveFileResolution(file, { content, resolved: true });
    },
    [blocks, saveFileResolution],
  );

  const toggleResolved = useCallback(
    async (file: WorktreeConflictFileDetails) => {
      const value = panesRef.current?.getResultValue() ?? file.result ?? '';
      const nextResolved = file.status !== 'resolved';
      clearTimer();
      pendingSaveRef.current = null;
      await saveWorktreeConflictFile(sessionId, {
        path: file.path,
        content: value,
        resolved: nextResolved,
      }).catch(() => undefined);
      setHasUnsaved(false);
    },
    [clearTimer, saveWorktreeConflictFile, sessionId],
  );

  const applyNonConflicting = useCallback(
    async (file: WorktreeConflictFileDetails, side: WorktreeConflictSide) => {
      const variant =
        side === 'ours'
          ? file.nonConflicting?.ours
          : file.nonConflicting?.theirs;
      if (variant === null || variant === undefined) return;
      const currentBlocks =
        panesRef.current?.getBlocks() ?? parseConflictBlocks(panesRef.current?.getResultValue() ?? file.result ?? '');
      const variantBlocks = parseConflictBlocks(variant);
      if (
        currentBlocks.length === 0 &&
        variantBlocks.length > 0 &&
        file.status === 'resolved' &&
        !variantBlocks.some((block) => blockReplacementsRef.current.has(blockSignature(block)))
      ) {
        // После перезагрузки решения по блокам не известны — не возвращаем
        // маркеры в уже разрешённый файл.
        return;
      }
      const bySignature = new Map<string, ParsedConflictBlock>();
      for (const block of currentBlocks) {
        bySignature.set(blockSignature(block), block);
      }
      const replacementFor = (block: ParsedConflictBlock, index: number): string => {
        const signature = blockSignature(block);
        const stored = blockReplacementsRef.current.get(signature);
        if (stored !== undefined) return stored;
        const matching = bySignature.get(signature);
        if (matching) return matching.raw;
        // После перезагрузки локальная карта решений могла потеряться:
        // если число блоков совпадает, сохраняем текущий блок по порядку.
        if (currentBlocks.length === variantBlocks.length && currentBlocks[index]) {
          return currentBlocks[index].raw;
        }
        return block.raw;
      };
      let nextText = '';
      let cursor = 0;
      for (let index = 0; index < variantBlocks.length; index += 1) {
        const block = variantBlocks[index];
        nextText += variant.slice(cursor, block.start);
        nextText += replacementFor(block, index);
        cursor = block.end;
      }
      nextText += variant.slice(cursor);
      panesRef.current?.replaceResult(nextText);
      const nextBlocks = parseConflictBlocks(nextText);
      setBlocks(nextBlocks);
      setActiveBlockIndex(nextBlocks.length > 0 ? 0 : -1);
      const shouldStayResolved =
        file.status === 'resolved' && nextBlocks.length === 0;
      clearTimer();
      pendingSaveRef.current = null;
      setHasUnsaved(false);
      await saveWorktreeConflictFile(sessionId, {
        path: file.path,
        content: nextText,
        ...(shouldStayResolved ? { resolved: true } : {}),
      }).catch(() => undefined);
    },
    [clearTimer, saveWorktreeConflictFile, sessionId],
  );

  const handleComplete = useCallback(async () => {
    await flushSave();
    try {
      await completeWorktreeConflict(sessionId);
    } catch {
      // ошибка уже в conflictError, черновики остаются
    }
  }, [completeWorktreeConflict, flushSave, sessionId]);

  const hasResolutionProgress =
    hasUnsaved ||
    conflictFiles.some((file) => file.status === 'resolved' || file.hasDraft);

  const handleCancelClick = useCallback(() => {
    if (hasResolutionProgress) {
      setPendingAcceptAllSide(null);
      setConfirmingCancel(true);
      return;
    }
    clearTimer();
    pendingSaveRef.current = null;
    void cancelWorktreeConflict(sessionId).catch(() => undefined);
  }, [cancelWorktreeConflict, clearTimer, hasResolutionProgress, sessionId]);

  const handleConfirmCancel = useCallback(async () => {
    if (cancelInFlightRef.current || conflictCanceling) return;
    cancelInFlightRef.current = true;
    setCancelBusy(true);
    clearTimer();
    pendingSaveRef.current = null;
    setHasUnsaved(false);
    try {
      await cancelWorktreeConflict(sessionId).catch(() => undefined);
    } finally {
      cancelInFlightRef.current = false;
      if (mountedRef.current) {
        setCancelBusy(false);
        setConfirmingCancel(false);
      }
    }
  }, [cancelWorktreeConflict, clearTimer, conflictCanceling, sessionId]);

  const openAcceptAllConfirm = useCallback((side: WorktreeConflictSide) => {
    setConfirmingCancel(false);
    setPendingAcceptAllSide(side);
  }, []);

  const handleAcceptAllFiles = useCallback(
    async (side: WorktreeConflictSide) => {
      if (acceptAllInFlightRef.current || acceptAllBusy) return;
      acceptAllInFlightRef.current = true;
      setAcceptAllBusy(true);
      try {
        await flushSave();
        await acceptAllConflictFiles(sessionId, side).catch(() => undefined);
      } finally {
        acceptAllInFlightRef.current = false;
        if (mountedRef.current) {
          setAcceptAllBusy(false);
          setPendingAcceptAllSide(null);
        }
      }
    },
    [acceptAllBusy, acceptAllConflictFiles, flushSave, sessionId],
  );

  const handleRestart = useCallback(async () => {
    clearTimer();
    pendingSaveRef.current = null;
    setHasUnsaved(false);
    setRestarting(true);
    try {
      await restartWorktreeConflictMerge(sessionId);
    } finally {
      if (mountedRef.current) setRestarting(false);
    }
  }, [clearTimer, restartWorktreeConflictMerge, sessionId]);

  const busy = conflictCompleting || conflictCanceling;
  const isStaleError = conflictError?.code === 'CONFLICT_STALE';

  return (
    <div
      data-worktree-conflict-resolver="true"
      data-conflict-id={conflict.conflictId}
      className="flex h-full min-h-0 flex-col bg-[#1e1f22] text-slate-200"
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-black/40 bg-[#2b2d30] px-4 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <GitMerge size={16} className="shrink-0 text-amber-400" />
          <span className="text-sm font-semibold text-slate-100">
            Разрешение конфликта слияния
          </span>
          <span
            data-conflict-branches="true"
            className="flex min-w-0 flex-wrap items-center gap-1 font-mono text-xs text-slate-300"
          >
            <span className="rounded bg-violet-600/20 px-1.5 py-0.5 text-violet-200">
              {conflict.branch}
            </span>
            <span className="text-slate-500">→</span>
            <span className="rounded bg-blue-600/20 px-1.5 py-0.5 text-blue-200">
              {conflict.baseBranch}
            </span>
          </span>
          <span
            data-conflict-counter="files"
            className="rounded-md border border-slate-700 px-1.5 py-0.5 text-[11px] text-slate-300"
          >
            Разрешено файлов: {conflict.resolvedFiles}/{conflict.totalFiles}
          </span>
          <span
            data-conflict-counter="conflicts"
            className="rounded-md border border-slate-700 px-1.5 py-0.5 text-[11px] text-slate-300"
          >
            Конфликтов осталось: {displayConflictCount}
          </span>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-conflict-accept-all-project="ours"
            disabled={busy || conflictSaving || acceptAllBusy}
            onClick={() => openAcceptAllConfirm('ours')}
            className="rounded-md border border-blue-500/40 bg-blue-600/15 px-2 py-1 text-xs text-blue-100 transition hover:bg-blue-600/30 disabled:opacity-50"
          >
            Принять всё слева (для всех)
          </button>
          <button
            type="button"
            data-conflict-accept-all-project="theirs"
            disabled={busy || conflictSaving || acceptAllBusy}
            onClick={() => openAcceptAllConfirm('theirs')}
            className="rounded-md border border-emerald-500/40 bg-emerald-600/15 px-2 py-1 text-xs text-emerald-100 transition hover:bg-emerald-600/30 disabled:opacity-50"
          >
            Принять всё справа (для всех)
          </button>
          <button
            type="button"
            data-conflict-complete="true"
            disabled={!allResolved || hasUnsaved || busy || conflictSaving || restarting}
            title={
              allResolved
                ? 'Создать squash-коммит с итоговым результатом'
                : 'Доступно после разрешения всех конфликтных файлов'
            }
            onClick={() => void handleComplete()}
            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-default disabled:opacity-45"
          >
            {conflictCompleting ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <Check size={13} />
            )}
            Завершить слияние
          </button>
          <button
            ref={cancelButtonRef}
            type="button"
            data-conflict-cancel="true"
            disabled={busy || acceptAllBusy}
            onClick={handleCancelClick}
            className="inline-flex items-center gap-1 rounded-md border border-slate-600 px-2 py-1 text-xs text-slate-300 transition hover:border-rose-500/60 hover:text-rose-200 disabled:opacity-50"
          >
            <X size={13} />
            Отменить
          </button>
        </div>
      </div>

      {conflictError && (
        <div
          data-conflict-error="true"
          data-conflict-error-code={conflictError.code ?? undefined}
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-rose-500/40 bg-rose-950/50 px-4 py-2 text-xs text-rose-100"
        >
          <AlertTriangle size={14} className="shrink-0" />
          <span className="min-w-0 flex-1 break-words">{conflictError.message}</span>
          {isStaleError && (
            <button
              type="button"
              data-conflict-restart="true"
              disabled={restarting}
              onClick={() => void handleRestart()}
              className="inline-flex items-center gap-1 rounded-md border border-rose-400/60 bg-rose-900/50 px-2 py-1 text-xs font-medium text-rose-100 hover:bg-rose-800/60 disabled:opacity-50"
            >
              {restarting ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <RotateCcw size={12} />
              )}
              Перезапустить слияние
            </button>
          )}
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <aside
          data-conflict-file-list="true"
          className="flex w-72 shrink-0 flex-col overflow-y-auto border-r border-slate-700/70 bg-[#25272b]"
        >
          <div className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Конфликтные файлы ({conflictFiles.length})
          </div>
          <div className="flex flex-col gap-0.5 px-1.5 pb-2">
            {conflictFiles.map((file) => {
              const isActive = file.path === activePath;
              const resolved = file.status === 'resolved';
              return (
                <button
                  key={file.path}
                  type="button"
                  data-conflict-file={file.path}
                  data-conflict-file-status={file.status}
                  data-conflict-file-type={file.conflictType}
                  data-conflict-file-binary={file.binary ? 'true' : 'false'}
                  data-conflict-file-active={isActive ? 'true' : 'false'}
                  onClick={() => void switchFile(file.path)}
                  className={`flex flex-col gap-0.5 rounded-md border px-2 py-1.5 text-left text-xs transition ${
                    isActive
                      ? 'border-amber-500/60 bg-amber-950/30'
                      : 'border-transparent hover:border-slate-600 hover:bg-white/5'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        resolved ? 'bg-emerald-500' : 'bg-rose-500'
                      }`}
                    />
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-100" title={file.path}>
                      {file.path}
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-1 pl-3.5 text-[10px] text-slate-400">
                    <span>{conflictTypeLabel(file.conflictType)}</span>
                    <span className="text-slate-600">·</span>
                    <span className={resolved ? 'text-emerald-300' : 'text-rose-300'}>
                      {resolved ? 'разрешён' : 'не разрешён'}
                    </span>
                    {file.binary && <span className="rounded bg-slate-700/70 px-1">бинарный</span>}
                    {file.oursDeleted && <span className="rounded bg-rose-900/60 px-1">удалён слева</span>}
                    {file.theirsDeleted && <span className="rounded bg-rose-900/60 px-1">удалён справа</span>}
                    {!resolved && file.conflictCount > 0 && (
                      <span className="text-amber-300">· блоков: {file.conflictCount}</span>
                    )}
                    {file.hasDraft && <span className="text-sky-300">· черновик</span>}
                  </span>
                </button>
              );
            })}
            {conflictFiles.length === 0 && (
              <div className="px-2 py-1 text-xs text-slate-500">Конфликтных файлов нет</div>
            )}
          </div>
          {autoMergedFiles.length > 0 && (
            <>
              <div className="border-t border-slate-700/60 px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Без конфликтов · включены автоматически ({autoMergedFiles.length})
              </div>
              <div className="flex flex-col gap-0.5 px-1.5 pb-3">
                {autoMergedFiles.map((file) => (
                  <div
                    key={file.path}
                    data-conflict-auto-merged={file.path}
                    className="flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-[11px] text-slate-400"
                    title="Файл изменён без конфликта и автоматически включён в результат слияния"
                  >
                    <Check size={11} className="shrink-0 text-emerald-500" />
                    <span className="truncate font-mono">{file.path}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </aside>

        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-700/70 bg-[#23252a] px-3 py-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {activeSummary && (
                <span className="truncate font-mono text-xs text-slate-200" title={activeSummary.path}>
                  {activeSummary.path}
                </span>
              )}
              {activeSummary && (
                <span className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-400">
                  {conflictTypeLabel(activeSummary.conflictType)}
                </span>
              )}
              {activeSummary && (
                <span
                  data-active-file-status={activeSummary.status}
                  className={`rounded px-1.5 py-0.5 text-[10px] ${
                    activeSummary.status === 'resolved'
                      ? 'bg-emerald-950/70 text-emerald-300'
                      : 'bg-rose-950/70 text-rose-300'
                  }`}
                >
                  {activeSummary.status === 'resolved' ? 'разрешён' : 'не разрешён'}
                </span>
              )}
              <span
                data-conflict-save-state={conflictSaving ? 'saving' : hasUnsaved ? 'unsaved' : 'saved'}
                className="text-[11px] text-slate-500"
              >
                {conflictSaving
                  ? 'Сохранение…'
                  : hasUnsaved
                    ? 'Есть несохранённые правки'
                    : 'Сохранено'}
              </span>
            </div>
            {activeDetails && !activeDetails.autoMerged && (
              <div className="flex flex-wrap items-center gap-1.5">
                {editableText && (
                  <>
                    <button
                      type="button"
                      data-conflict-apply-nonconflicting="ours"
                      onClick={() => void applyNonConflicting(activeDetails, 'ours')}
                      disabled={busy || conflictSaving}
                      className="rounded-md border border-blue-500/40 px-2 py-1 text-[11px] text-blue-100 hover:bg-blue-600/20 disabled:opacity-50"
                      title="Перенести в результат все неконфликтные изменения текущей ветки, не трогая конфликтные блоки"
                    >
                      Применить изменения без конфликтов слева
                    </button>
                    <button
                      type="button"
                      data-conflict-apply-nonconflicting="theirs"
                      onClick={() => void applyNonConflicting(activeDetails, 'theirs')}
                      disabled={busy || conflictSaving}
                      className="rounded-md border border-emerald-500/40 px-2 py-1 text-[11px] text-emerald-100 hover:bg-emerald-600/20 disabled:opacity-50"
                      title="Перенести в результат все неконфликтные изменения вливаемой ветки, не трогая конфликтные блоки"
                    >
                      Применить изменения без конфликтов справа
                    </button>
                  </>
                )}
                <button
                  type="button"
                  data-conflict-accept-all-file="ours"
                  onClick={() => void applySideToFile(activeDetails, 'ours')}
                  disabled={busy || conflictSaving}
                  className="rounded-md border border-blue-500/40 px-2 py-1 text-[11px] text-blue-100 hover:bg-blue-600/20 disabled:opacity-50"
                  title="Полностью заменить результат файла содержимым текущей ветки"
                >
                  Принять всё слева
                </button>
                <button
                  type="button"
                  data-conflict-accept-all-file="theirs"
                  onClick={() => void applySideToFile(activeDetails, 'theirs')}
                  disabled={busy || conflictSaving}
                  className="rounded-md border border-emerald-500/40 px-2 py-1 text-[11px] text-emerald-100 hover:bg-emerald-600/20 disabled:opacity-50"
                  title="Полностью заменить результат файла содержимым вливаемой ветки"
                >
                  Принять всё справа
                </button>
                {editableText && (
                  <>
                    <button
                      type="button"
                      data-conflict-prev="true"
                      disabled={activeBlocksCount === 0}
                      onClick={() => revealBlock(activeBlockIndex - 1)}
                      className="inline-flex items-center gap-0.5 rounded-md border border-slate-700 px-1.5 py-1 text-[11px] text-slate-300 hover:bg-white/5 disabled:opacity-40"
                      aria-label="Предыдущий конфликт"
                      title="Предыдущий конфликт"
                    >
                      <ChevronLeft size={13} />
                    </button>
                    <span
                      data-conflict-block-counter="true"
                      className="min-w-[92px] text-center text-[11px] text-slate-400"
                    >
                      {activeBlocksCount > 0
                        ? `Конфликт ${Math.max(0, activeBlockIndex) + 1} из ${activeBlocksCount}`
                        : 'Конфликты разрешены'}
                    </span>
                    <button
                      type="button"
                      data-conflict-next="true"
                      disabled={activeBlocksCount === 0}
                      onClick={() => revealBlock(activeBlockIndex + 1)}
                      className="inline-flex items-center gap-0.5 rounded-md border border-slate-700 px-1.5 py-1 text-[11px] text-slate-300 hover:bg-white/5 disabled:opacity-40"
                      aria-label="Следующий конфликт"
                      title="Следующий конфликт"
                    >
                      <ChevronRight size={13} />
                    </button>
                    <button
                      type="button"
                      data-conflict-toggle-resolved="true"
                      disabled={busy || conflictSaving}
                      onClick={() => void toggleResolved(activeDetails)}
                      className={`rounded-md border px-2 py-1 text-[11px] transition disabled:opacity-50 ${
                        activeDetails.status === 'resolved'
                          ? 'border-slate-600 text-slate-300 hover:bg-white/5'
                          : 'border-emerald-500/50 text-emerald-200 hover:bg-emerald-600/20'
                      }`}
                    >
                      {activeDetails.status === 'resolved' ? 'Снять отметку' : 'Отметить решённым'}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {conflictFileLoading && !activeDetails ? (
            <div className="flex flex-1 items-center justify-center text-xs text-slate-500">
              <Loader2 size={15} className="mr-2 animate-spin" /> Загрузка файла…
            </div>
          ) : activeDetails ? (
            editableText ? (
              <WorktreeConflictPanes
                key={`${conflict.conflictId}:${activeDetails.path}`}
                ref={panesRef}
                conflictId={conflict.conflictId}
                file={activeDetails}
                baseBranch={conflict.baseBranch}
                branch={conflict.branch}
                activeBlockIndex={activeBlockIndex}
                onActiveBlockChange={handleActiveBlockChange}
                onResultChange={handleResultChange}
                onBlockAccepted={(signature, replacement) => {
                  blockReplacementsRef.current.set(signature, replacement);
                }}
                onSaveRequest={() => {
                  void flushSave();
                }}
              />
            ) : (
              <div
                data-conflict-stub="true"
                className="flex min-h-0 flex-1 flex-col overflow-hidden"
              >
                <div className="flex min-h-0 flex-1">
                  <div className="flex min-h-0 min-w-0 flex-1 flex-col border-r border-slate-700/70">
                    <div className="shrink-0 border-b border-slate-700/70 bg-[#25272b] px-2 py-1 text-[11px] font-semibold text-slate-300">
                      Текущая ветка ({conflict.baseBranch})
                    </div>
                    <div className="min-h-0 flex-1 overflow-auto p-3 font-mono text-xs whitespace-pre-wrap text-slate-300">
                      {activeDetails.oursDeleted
                        ? 'Файл отсутствует (удалён в текущей ветке)'
                        : activeDetails.binary
                          ? 'Бинарный файл — текстовый просмотр недоступен'
                          : activeDetails.ours ?? ''}
                    </div>
                  </div>
                  <div className="flex min-h-0 min-w-0 flex-[1.15] flex-col border-r border-slate-700/70 bg-[#1b1c1f]">
                    <div className="shrink-0 border-b border-slate-700/70 bg-[#25272b] px-2 py-1 text-[11px] font-semibold text-slate-200">
                      Результат
                    </div>
                    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-5 text-center">
                      <AlertTriangle size={22} className="text-amber-400" />
                      <div className="text-sm font-medium text-slate-100">
                        {activeDetails.binary
                          ? 'Бинарный конфликт'
                          : 'Файл изменён в одной ветке и удалён в другой'}
                      </div>
                      <p className="max-w-md text-xs leading-relaxed text-slate-400">
                        {activeDetails.binary
                          ? 'Этот файл нельзя отредактировать как текст. Выберите версию, которая должна остаться в результате слияния.'
                          : 'Выберите, оставить файл или удалить его в итоговом результате слияния.'}
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        <button
                          type="button"
                          data-conflict-choice="ours"
                          disabled={busy || conflictSaving}
                          onClick={() => void applySideToFile(activeDetails, 'ours')}
                          className="rounded-md border border-blue-500/50 bg-blue-600/20 px-3 py-1.5 text-xs font-medium text-blue-100 hover:bg-blue-600/35 disabled:opacity-50"
                        >
                          {activeDetails.binary
                            ? 'Взять из текущей ветки (слева)'
                            : activeDetails.oursExists
                              ? 'Оставить файл (слева)'
                              : 'Удалить файл (слева)'}
                        </button>
                        <button
                          type="button"
                          data-conflict-choice="theirs"
                          disabled={busy || conflictSaving}
                          onClick={() => void applySideToFile(activeDetails, 'theirs')}
                          className="rounded-md border border-emerald-500/50 bg-emerald-600/20 px-3 py-1.5 text-xs font-medium text-emerald-100 hover:bg-emerald-600/35 disabled:opacity-50"
                        >
                          {activeDetails.binary
                            ? 'Взять из вливаемой ветки (справа)'
                            : activeDetails.theirsExists
                              ? 'Оставить файл (справа)'
                              : 'Удалить файл (справа)'}
                        </button>
                        {activeDetails.status === 'resolved' && (
                          <span className="rounded bg-emerald-950/70 px-2 py-1 text-[11px] text-emerald-300">
                            Разрешён: {summarizeResolvedChoice(activeDetails)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                    <div className="shrink-0 border-b border-slate-700/70 bg-[#25272b] px-2 py-1 text-[11px] font-semibold text-slate-300">
                      Вливается ({conflict.branch})
                    </div>
                    <div className="min-h-0 flex-1 overflow-auto p-3 font-mono text-xs whitespace-pre-wrap text-slate-300">
                      {activeDetails.theirsDeleted
                        ? 'Файл отсутствует (удалён во вливаемой ветке)'
                        : activeDetails.binary
                          ? 'Бинарный файл — текстовый просмотр недоступен'
                          : activeDetails.theirs ?? ''}
                    </div>
                  </div>
                </div>
              </div>
            )
          ) : (
            <div className="flex flex-1 items-center justify-center text-xs text-slate-500">
              Выберите файл в списке слева
            </div>
          )}
        </section>
      </div>

      {confirmingCancel && (
        <WorktreeConflictConfirmDialog
          variant="cancel-resolution"
          busy={cancelBusy || conflictCanceling}
          returnFocusRef={cancelButtonRef}
          onCancel={() => {
            if (cancelBusy || conflictCanceling) return;
            setConfirmingCancel(false);
          }}
          onConfirm={() => void handleConfirmCancel()}
        />
      )}

      {pendingAcceptAllSide && (
        <WorktreeConflictConfirmDialog
          variant="accept-all"
          side={pendingAcceptAllSide}
          conflictCount={conflictFiles.length}
          busy={acceptAllBusy || conflictSaving}
          onCancel={() => {
            if (acceptAllBusy || conflictSaving) return;
            setPendingAcceptAllSide(null);
          }}
          onConfirm={() => {
            if (pendingAcceptAllSide) void handleAcceptAllFiles(pendingAcceptAllSide);
          }}
        />
      )}
    </div>
  );
}
