import { ArrowUpRight, ListTodo, Loader2 } from 'lucide-react';
import { useTasksStore } from '../store';
import { openSessionById } from '@/modules/sessions/openSession';

/**
 * Заметный баннер «Задача в работе» для редактора/карточки задачи: показывается,
 * пока md-файл задачи имеет эффективный статус `in-progress`, и позволяет перейти
 * к выполняющей её AI-сессии. Обновляется вместе со стором задач.
 */
export function TaskInProgressNotice({ relativePath }: { relativePath: string | null }) {
  const task = useTasksStore((state) =>
    relativePath ? state.tasks.find((item) => item.path === relativePath) ?? null : null,
  );
  if (!task || task.status !== 'in-progress') return null;
  const session = task.executingSession ?? null;
  return (
    <div
      data-task-in-progress-notice="true"
      data-task-id={task.id}
      data-task-executing-session={session?.id ?? undefined}
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-sky-500/40 bg-sky-950/50 px-3 py-1.5 text-[11px] text-sky-100"
    >
      <span className="inline-flex shrink-0 items-center gap-1.5 font-semibold text-sky-200">
        <Loader2 size={12} className="animate-spin text-sky-300" />
        Задача · in-progress
      </span>
      <span className="min-w-0 flex-1 truncate">
        <ListTodo size={11} className="mr-1 inline-block shrink-0 text-sky-300" />
        «{task.title || task.id}»{' '}
        {session ? (
          <>
            выполняет AI-сессия «{session.title || session.id}»
            <span className="ml-1 font-mono text-[10px] text-sky-300/80">({session.id})</span>
          </>
        ) : (
          'отмечена как выполняемая'
        )}
      </span>
      {session && (
        <button
          type="button"
          data-task-open-session={session.id}
          title={`Открыть AI-сессию «${session.title || session.id}»`}
          onClick={() => openSessionById(session.id)}
          className="inline-flex shrink-0 items-center gap-1 rounded border border-sky-400/60 bg-sky-500/20 px-1.5 py-0.5 text-[11px] font-medium text-sky-100 transition hover:bg-sky-500/35 hover:text-white"
        >
          Открыть сессию
          <ArrowUpRight size={11} />
        </button>
      )}
    </div>
  );
}
