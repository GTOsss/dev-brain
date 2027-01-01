import { useEffect, useRef, type SyntheticEvent as ReactSyntheticEvent } from 'react';
import { AlertTriangle, FolderTree, Loader2, X } from 'lucide-react';
import {
  useProjectsStore,
  type ProjectSystemFilesMode,
  type ProjectSystemFilesPrompt,
} from '@/modules/projects/store';

interface SystemFilesDialogContentProps {
  prompt: ProjectSystemFilesPrompt;
}

/**
 * Содержимое диалога системных директорий/файлов (регламент модальных окон — 9-1.4):
 * `Esc`/клик по фону — отмена, `Ctrl/Cmd+Enter` — «Создать отсутствующие», фокус внутрь
 * (на «Отмена») и возврат после закрытия; во время загрузки закрытие и повторное
 * подтверждение игнорируются.
 */
function SystemFilesDialogContent({ prompt }: SystemFilesDialogContentProps) {
  const loading = useProjectsStore((s) => s.loading);
  const error = useProjectsStore((s) => s.error);
  const resolvePrompt = useProjectsStore((s) => s.resolveSystemFilesPrompt);
  const cancelPrompt = useProjectsStore((s) => s.cancelSystemFilesPrompt);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const loadingRef = useRef(loading);
  const resolveRef = useRef(resolvePrompt);
  const cancelRefFn = useRef(cancelPrompt);
  loadingRef.current = loading;
  resolveRef.current = resolvePrompt;
  cancelRefFn.current = cancelPrompt;

  useEffect(() => {
    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!loadingRef.current) cancelRefFn.current();
        return;
      }
      if (
        event.key === 'Enter' &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat && !loadingRef.current) {
          void resolveRef.current('create-missing');
        }
        return;
      }
      if (event.key === 'Tab') {
        const focusables = dialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (!focusables || focusables.length === 0) {
          event.preventDefault();
          dialogRef.current?.focus({ preventScroll: true });
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (event.shiftKey) {
          if (active === first || !dialogRef.current?.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialogRef.current?.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      const restore = restoreFocusRef.current;
      if (restore?.isConnected) {
        restore.focus?.({ preventScroll: true });
      }
    };
    // Фокус ставится и возвращается один раз за жизнь диалога.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dismissOnBackdrop = (event: ReactSyntheticEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && !loadingRef.current) cancelRefFn.current();
  };

  const handleAction = (mode: ProjectSystemFilesMode) => {
    if (loadingRef.current) return;
    void resolveRef.current(mode);
  };

  return (
    <div
      data-system-files-dialog-backdrop="true"
      className="fixed inset-0 z-[140] flex items-start justify-center bg-black/45 pt-24"
      onMouseDown={dismissOnBackdrop}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="system-files-dialog-title"
        aria-describedby="system-files-dialog-message"
        data-system-files-dialog="true"
        tabIndex={-1}
        className="flex w-[min(600px,92vw)] flex-col rounded-xl border border-slate-700 bg-[#2b2d30] p-4 shadow-2xl outline-none"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-medium text-slate-100">
            <AlertTriangle size={15} className="text-amber-400" />
            <span id="system-files-dialog-title">Системные директории и файлы проекта</span>
          </div>
          <button
            type="button"
            title="Закрыть (Esc)"
            aria-label="Закрыть"
            disabled={loading}
            onClick={() => cancelRefFn.current()}
            className="rounded p-1 text-slate-400 transition hover:bg-white/10 hover:text-white disabled:cursor-default disabled:opacity-40"
          >
            <X size={14} />
          </button>
        </div>

        <p
          id="system-files-dialog-message"
          className="mb-2 text-xs leading-relaxed text-slate-300"
        >
          В папке проекта уже есть системные элементы dev-brain. Выберите, что сделать:
          досоздать только отсутствующие или перезаписать системные файлы стартовыми
          шаблонами.
        </p>
        <div
          className="mb-3 truncate font-mono text-[11px] text-slate-500"
          title={prompt.projectPath}
        >
          {prompt.projectPath}
        </div>

        <div className="mb-3 rounded-md border border-slate-700/70 bg-[#1e1f22] px-3 py-2">
          <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-slate-400">
            <FolderTree size={12} />
            Уже существует
          </div>
          <ul className="max-h-36 overflow-y-auto font-mono text-[11px] text-slate-300">
            {prompt.existing.map((entry) => (
              <li key={entry} className="truncate">
                {entry}
              </li>
            ))}
          </ul>
          {prompt.missing.length > 0 && (
            <div className="mt-2 border-t border-slate-700/60 pt-2 text-[11px] text-slate-500">
              Будет досоздано отсутствующих элементов: {prompt.missing.length}
            </div>
          )}
        </div>

        {error && (
          <div className="mb-3 rounded border border-red-500/30 bg-red-950/30 px-2 py-1.5 text-[11px] text-red-300">
            {error}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-[11px] text-slate-500">
            Ctrl+Enter — подтвердить · Esc — отмена
          </span>
          <button
            ref={cancelRef}
            type="button"
            data-system-files-cancel="true"
            title="Отмена (Esc)"
            disabled={loading}
            onClick={() => cancelRefFn.current()}
            className="rounded-md px-3 py-1.5 text-xs text-slate-400 transition hover:bg-white/5 hover:text-slate-200 disabled:cursor-default disabled:opacity-40"
          >
            Отмена
          </button>
          <button
            type="button"
            data-system-files-overwrite="true"
            title="Перезаписать системные файлы стартовыми шаблонами"
            disabled={loading}
            onClick={() => handleAction('overwrite')}
            className="rounded-md border border-amber-500/50 bg-amber-950/30 px-3 py-1.5 text-xs font-medium text-amber-200 transition hover:bg-amber-950/60 disabled:cursor-default disabled:opacity-50"
          >
            Перезаписать
          </button>
          <button
            type="button"
            data-system-files-submit="true"
            title="Создать отсутствующие (Ctrl+Enter)"
            disabled={loading}
            onClick={() => handleAction('create-missing')}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500 disabled:cursor-default disabled:opacity-50"
          >
            {loading && <Loader2 size={12} className="animate-spin" />}
            Создать отсутствующие
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Диалог при открытии проекта, в котором уже есть системные директории/файлы
 * dev-brain: пользователь выбирает — досоздать отсутствующее или перезаписать.
 */
export function SystemFilesDialog() {
  const prompt = useProjectsStore((s) => s.systemFilesPrompt);
  if (!prompt) return null;
  return (
    <SystemFilesDialogContent
      key={`${prompt.path}\u0000${prompt.projectPath}`}
      prompt={prompt}
    />
  );
}
