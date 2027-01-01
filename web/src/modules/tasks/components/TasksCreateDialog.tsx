import {
  useEffect,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';
import { FilePlus, FolderPlus } from 'lucide-react';

interface TasksCreateDialogProps {
  kind: 'spec' | 'directory';
  name: string;
  error: string | null;
  busy: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onClose: () => void;
}

/** Диалог ввода имени новой спеки или директории `.spec/`. */
export function TasksCreateDialog({
  kind,
  name,
  error,
  busy,
  inputRef,
  onChange,
  onSubmit,
  onClose,
}: TasksCreateDialogProps) {
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      const length = input.value.length;
      input.setSelectionRange(length, length);
    });
    return () => window.cancelAnimationFrame(frame);
    // Фокус ставится один раз при открытии диалога.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!busy) onClose();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      if (!busy) onSubmit();
    }
  };

  const isSpec = kind === 'spec';

  return (
    <div
      className="fixed inset-0 z-[150] flex items-start justify-center bg-black/35 pt-28"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
      onKeyDown={handleKeyDown}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="tasks-create-dialog-title"
        data-tasks-create-dialog={kind}
        className="w-[min(460px,92vw)] rounded-xl border border-slate-700 bg-[#2b2d30] p-4 shadow-2xl"
      >
        <div
          id="tasks-create-dialog-title"
          className="mb-1 flex items-center gap-2 text-sm font-medium text-slate-100"
        >
          {isSpec ? (
            <FilePlus size={15} className="text-blue-400" />
          ) : (
            <FolderPlus size={15} className="text-blue-400" />
          )}
          {isSpec ? 'Новая спека' : 'Новая директория спецификации'}
        </div>
        <div className="mb-3 text-[11px] leading-relaxed text-slate-500">
          {isSpec ? (
            <>
              Файл <span className="font-mono text-slate-400">.md</span> внутри{' '}
              <span className="font-mono text-slate-400">.spec/</span>. Формат:{' '}
              <span className="font-mono text-slate-400">&lt;раздел&gt;/&lt;файл&gt;.md</span>{' '}
              или <span className="font-mono text-slate-400">&lt;файл&gt;</span> при выбранном
              разделе; расширение <span className="font-mono text-slate-400">.md</span>{' '}
              добавится автоматически. Вложенные папки не поддерживаются.
            </>
          ) : (
            <>
              Новый раздел (каталог верхнего уровня) в{' '}
              <span className="font-mono text-slate-400">.spec/</span>. Введите имя без{' '}
              <span className="font-mono text-slate-400">/</span> — вложенные папки не
              поддерживаются.
            </>
          )}
        </div>
        <input
          ref={inputRef}
          value={name}
          disabled={busy}
          data-tasks-create-input="true"
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.stopPropagation();
              if (!busy) onSubmit();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              if (!busy) onClose();
            }
          }}
          placeholder={
            isSpec ? 'например: 11-новый-раздел/11-1-файл.md' : 'например: 11-новый-раздел'
          }
          className="w-full rounded-md border border-slate-600 bg-[#1e1f22] px-2.5 py-2 font-mono text-xs text-slate-100 outline-none placeholder:text-slate-600 focus:border-blue-500 disabled:opacity-60"
        />
        {error && (
          <div
            data-tasks-create-error="true"
            className="mt-2 rounded border border-red-500/30 bg-red-950/30 px-2 py-1.5 text-[11px] text-red-300"
          >
            {error}
          </div>
        )}
        <div className="mt-4 flex items-center justify-between gap-2">
          <span className="text-[10px] text-slate-500">Enter — создать · Esc — отмена</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              title="Отмена (Esc)"
              disabled={busy}
              onClick={onClose}
              className="rounded-md px-3 py-1.5 text-xs text-slate-400 transition hover:bg-white/5 hover:text-slate-200 disabled:opacity-50"
            >
              Отмена
            </button>
            <button
              type="button"
              title="Создать (Enter)"
              disabled={busy}
              onClick={onSubmit}
              className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500 disabled:cursor-default disabled:opacity-50"
            >
              {busy ? 'Создание…' : 'Создать'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
