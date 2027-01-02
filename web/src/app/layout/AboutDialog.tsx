import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  HelpCircle,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  describeRelease,
  formatBuiltAt,
  getRuntimeOverlayPhase,
  getVisibleRuntimeError,
  isRuntimeApplyInProgress,
  requestRuntimeReleases,
  selectAvailableUpdate,
  shortCommit,
  sortReleaseNotesAsc,
  useRuntimeStore,
} from '@/modules/runtime';
import type { RuntimeRelease, RuntimeReleaseNote } from '@/modules/runtime';
import { isTopModalLayer, useModalLayer } from '@/shared/ui/modalLayer';
import { ReleaseHistory } from './ReleaseHistory';

interface AboutDialogProps {
  open: boolean;
  onClose: () => void;
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-2">
      <span className="w-24 shrink-0 text-slate-500">{label}</span>
      <span className="min-w-0 flex-1">{children}</span>
    </div>
  );
}

function ReleaseDetails({
  release,
  showFullCommit = false,
}: {
  release: RuntimeRelease;
  showFullCommit?: boolean;
}) {
  const short = shortCommit(release.commit);
  const full = release.commit.trim();
  return (
    <div className="space-y-1 rounded-md border border-slate-700/70 bg-[#1e1f22] px-3 py-2 text-xs">
      {release.version && (
        <DetailRow label="Версия">
          <span className="break-all font-mono text-slate-200">{release.version}</span>
        </DetailRow>
      )}
      <DetailRow label="Релиз">
        <span className="break-all font-mono text-slate-200">{release.id}</span>
      </DetailRow>
      <DetailRow label="Коммит">
        <span
          className="break-all font-mono text-slate-200"
          title={full || undefined}
        >
          {short}
          {showFullCommit && full && full !== short && (
            <span className="text-slate-500"> · {full}</span>
          )}
        </span>
      </DetailRow>
      <DetailRow label="Ветка">
        <span className="break-all font-mono text-slate-200">{release.branch || '—'}</span>
      </DetailRow>
      <DetailRow label="Сборка">
        <span className="text-slate-200">{formatBuiltAt(release.builtAt)}</span>
      </DetailRow>
    </div>
  );
}

export function AboutDialog({ open, onClose }: AboutDialogProps) {
  const enabled = useRuntimeStore((s) => s.enabled);
  const status = useRuntimeStore((s) => s.status);
  const pendingRelease = useRuntimeStore((s) => s.pendingRelease);
  const pendingReleaseId = useRuntimeStore((s) => s.pendingReleaseId);
  const visibleError = useRuntimeStore(getVisibleRuntimeError);
  const overlayPhase = useRuntimeStore(getRuntimeOverlayPhase);
  const applying = useRuntimeStore(isRuntimeApplyInProgress);
  const requestUpdate = useRuntimeStore((s) => s.requestUpdate);
  const refresh = useRuntimeStore((s) => s.refresh);
  const checkForUpdates = useRuntimeStore((s) => s.checkForUpdates);
  const dismissError = useRuntimeStore((s) => s.dismissError);

  const [checking, setChecking] = useState(false);
  const [history, setHistory] = useState<RuntimeReleaseNote[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyFailed, setHistoryFailed] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const modalLayer = useModalLayer(open);

  const loadHistory = useCallback(async () => {
    const list = await requestRuntimeReleases();
    if (list) {
      setHistory(sortReleaseNotesAsc(list));
      setHistoryFailed(false);
    } else {
      setHistoryFailed(true);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      setHistory([]);
      setHistoryFailed(false);
      setHistoryLoading(false);
      return;
    }
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus({ preventScroll: true });
    setChecking(false);
    return () => {
      const preferred = restoreFocusRef.current;
      const restore =
        preferred?.isConnected && preferred !== document.body
          ? preferred
          : document.querySelector<HTMLElement>('[data-help-button="true"]');
      restore?.focus({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setHistory([]);
    setHistoryFailed(false);
    if (!enabled) {
      setHistoryLoading(false);
      return;
    }
    let cancelled = false;
    setHistoryLoading(true);
    void requestRuntimeReleases().then((list) => {
      if (cancelled) return;
      if (list) {
        setHistory(sortReleaseNotesAsc(list));
        setHistoryFailed(false);
      } else {
        setHistoryFailed(true);
      }
      setHistoryLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open, enabled]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // Вложенная модалка (например, RuntimeConfirmDialog) регистрируется в стеке
      // слоёв позже и обрабатывает клавиши сама; About не вмешивается, пока она открыта.
      if (!isTopModalLayer(modalLayer)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) onCloseRef.current();
        return;
      }
      if (
        event.key === 'Enter' &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey
      ) {
        // У информационного диалога нет основной кнопки, но сочетание не должно
        // активировать действия нижележащих слоёв.
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key === 'Tab') {
        const root = dialogRef.current;
        if (!root) return;
        const focusables = root.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) {
          event.preventDefault();
          root.focus({ preventScroll: true });
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const activeElement = document.activeElement;
        if (event.shiftKey) {
          if (activeElement === first || activeElement === root || !root.contains(activeElement)) {
            event.preventDefault();
            last.focus();
          }
        } else if (activeElement === last || !root.contains(activeElement)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, modalLayer]);

  if (!open) return null;

  const active = enabled ? status?.active ?? null : null;
  const available = enabled ? status?.available ?? [] : [];
  const availableUpdate = enabled ? selectAvailableUpdate(active, available) : null;
  const targetRelease = enabled
    ? status?.target ??
      pendingRelease ??
      (pendingReleaseId
        ? available.find((release) => release.id === pendingReleaseId) ?? null
        : null)
    : null;
  const applyingNow = enabled && (applying || overlayPhase !== null);

  const changelogRelease = availableUpdate?.changelog?.trim()
    ? availableUpdate
    : active?.changelog?.trim()
      ? active
      : null;

  const fallbackNote: RuntimeReleaseNote | null = changelogRelease
    ? {
        version: (changelogRelease.version || changelogRelease.id).replace(/^v/i, ''),
        date: changelogRelease.builtAt ? changelogRelease.builtAt.slice(0, 10) : '',
        tag: changelogRelease.version ? `v${changelogRelease.version}` : undefined,
        markdown: changelogRelease.changelog ?? '',
      }
    : null;
  const historyReleases =
    history.length > 0 ? history : !historyLoading && fallbackNote ? [fallbackNote] : [];
  const preferredVersions = [availableUpdate?.version, active?.version];

  const updater = enabled ? status?.updater ?? null : null;
  const updaterError = updater?.lastError && !visibleError ? updater.lastError : null;

  const handleCheck = async () => {
    if (checking || applyingNow) return;
    setChecking(true);
    try {
      if (updater?.configured) {
        await checkForUpdates();
      } else {
        await refresh();
      }
      await loadHistory();
    } finally {
      setChecking(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[170] flex items-center justify-center bg-black/50 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-dialog-title"
        data-about-dialog="true"
        tabIndex={-1}
        className="flex h-[min(86vh,840px)] w-[min(1100px,94vw)] flex-col overflow-hidden rounded-xl border border-slate-700 bg-[#2b2d30] shadow-2xl outline-none"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-black/40 px-4">
          <HelpCircle size={16} className="text-blue-400" />
          <span id="about-dialog-title" className="text-sm font-semibold text-white">
            О Dev Brain
          </span>
          <button
            ref={closeButtonRef}
            type="button"
            data-about-close="true"
            title="Закрыть"
            aria-label="Закрыть"
            onClick={onClose}
            className="ml-auto rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col">
          <div className="grid h-[208px] shrink-0 grid-cols-1 gap-3 overflow-y-auto border-b border-black/30 p-3 text-xs md:grid-cols-2">
            <section data-about-section="current" className="min-w-0">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                Текущий релиз
              </h3>
            {!enabled ? (
              <div
                data-about-runtime-disabled="true"
                className="rounded-lg border border-slate-700/60 bg-[#1e1f22] p-3 leading-relaxed text-slate-400"
              >
                Runtime-режим не активен (запуск из исходников / dev). Сведения о релизе,
                обновлениях и changelog доступны только при работе через runtime-gateway.
              </div>
            ) : active ? (
              <ReleaseDetails release={active} showFullCommit />
            ) : (
              <div className="rounded-lg border border-slate-700/60 bg-[#1e1f22] p-3 text-slate-400">
                Активный релиз не определён.
              </div>
            )}
          </section>

          <section data-about-section="updates" className="min-w-0">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
              Обновления
            </h3>
            {!enabled ? (
              <div
                data-about-updates-disabled="true"
                className="rounded-lg border border-slate-700/60 bg-[#1e1f22] p-3 leading-relaxed text-slate-400"
              >
                Обновления доступны только в runtime-режиме.
              </div>
            ) : (
              <div className="space-y-2">
                {visibleError && (
                  <div
                    role="alert"
                    data-about-error="true"
                    className="flex items-start gap-2 rounded-md border border-red-500/40 bg-red-950/30 px-3 py-2 text-red-200"
                  >
                    <AlertTriangle size={14} className="mt-0.5 shrink-0 text-red-400" />
                    <div className="min-w-0 flex-1 break-words leading-relaxed">
                      {visibleError}
                    </div>
                    <button
                      type="button"
                      data-about-error-dismiss="true"
                      title="Закрыть"
                      aria-label="Закрыть сообщение об ошибке"
                      onClick={dismissError}
                      className="shrink-0 rounded p-1 text-red-300/80 transition hover:bg-white/10 hover:text-white"
                    >
                      <X size={13} />
                    </button>
                  </div>
                )}

                {updaterError && (
                  <div
                    data-about-updater-error="true"
                    className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-amber-200/90"
                  >
                    Внешняя проверка обновлений: {updaterError}
                  </div>
                )}

                {overlayPhase && (
                  <div
                    data-about-applying={overlayPhase}
                    className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-amber-200"
                  >
                    <Loader2 size={14} className="mt-0.5 shrink-0 animate-spin" />
                    <div className="min-w-0 leading-relaxed">
                      <div className="font-medium">
                        {overlayPhase === 'rolling_back'
                          ? 'Выполняется откат на предыдущую версию…'
                          : 'Применяется обновление…'}
                      </div>
                      <div className="mt-0.5 text-amber-200/80">
                        {targetRelease
                          ? `Целевой релиз: ${describeRelease(targetRelease)}`
                          : pendingReleaseId
                            ? `Целевой релиз: ${pendingReleaseId}`
                            : 'Ожидание завершения операции.'}
                      </div>
                      <div className="mt-0.5 text-amber-200/70">
                        Действия обновления недоступны до завершения операции.
                      </div>
                    </div>
                  </div>
                )}

                {availableUpdate ? (
                  <div
                    data-about-available="true"
                    data-about-release={availableUpdate.id}
                    className="space-y-2 rounded-lg border border-blue-400/30 bg-blue-500/[0.06] p-3"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-blue-200">
                        Доступно обновление
                      </span>
                      <button
                        type="button"
                        data-about-apply="true"
                        disabled={applyingNow}
                        onClick={() => requestUpdate(availableUpdate)}
                        className="ml-auto inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-2.5 py-1.5 text-[11px] font-semibold text-white transition hover:bg-blue-500 disabled:cursor-default disabled:opacity-50"
                      >
                        <ArrowDownToLine size={12} />
                        Обновить версию
                      </button>
                    </div>
                    <ReleaseDetails release={availableUpdate} />
                  </div>
                ) : (
                  <div
                    data-about-no-updates="true"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-700/70 bg-[#1e1f22] px-3 py-2 text-slate-300"
                  >
                    <span>Установлена последняя версия — обновлений нет.</span>
                    <button
                      type="button"
                      data-about-check="true"
                      disabled={checking || applyingNow}
                      onClick={() => void handleCheck()}
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-600 px-2.5 py-1.5 text-[11px] text-slate-200 transition hover:bg-white/5 disabled:cursor-default disabled:opacity-50"
                    >
                      {checking ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <RefreshCw size={12} />
                      )}
                      {checking ? 'Проверка…' : 'Проверить обновления'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>
          </div>

          <section data-about-section="changelog" className="flex min-h-0 flex-1 flex-col">
            <h3 className="sr-only">Changelog</h3>
            {!enabled ? (
              <div className="flex min-h-0 flex-1 p-3 text-xs">
                <div
                  data-about-changelog-disabled="true"
                  className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-slate-700/60 bg-[#1e1f22] p-3 leading-relaxed text-slate-400"
                >
                  Changelog и история релизов доступны только в runtime-режиме.
                </div>
              </div>
            ) : historyLoading && historyReleases.length === 0 ? (
              <div className="flex min-h-0 flex-1 p-3 text-xs">
                <div
                  data-about-changelog-loading="true"
                  className="flex min-h-0 flex-1 items-start gap-2 rounded-lg border border-slate-700/60 bg-[#1e1f22] p-3 text-slate-400"
                >
                  <Loader2 size={13} className="animate-spin" />
                  Загрузка истории релизов…
                </div>
              </div>
            ) : historyReleases.length > 0 ? (
              <ReleaseHistory
                releases={historyReleases}
                preferredVersions={preferredVersions}
                activeVersion={active?.version}
                availableUpdateVersion={availableUpdate?.version}
              />
            ) : (
              <div className="flex min-h-0 flex-1 p-3 text-xs">
                <div
                  data-about-changelog-empty="true"
                  className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-slate-700/60 bg-[#1e1f22] p-3 leading-relaxed text-slate-400"
                >
                  <div>
                    {historyFailed
                      ? 'Не удалось загрузить историю релизов.'
                      : 'История релизов пока пуста.'}
                  </div>
                  {active && (
                    <div className="mt-1 break-all font-mono text-[11px] text-slate-500">
                      {active.id} · {shortCommit(active.commit)} ·{' '}
                      {formatBuiltAt(active.builtAt)} · ветка {active.branch || '—'}
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
