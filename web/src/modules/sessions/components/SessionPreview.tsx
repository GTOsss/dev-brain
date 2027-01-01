import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, FileText, GitBranch, ListTodo, ShieldCheck } from 'lucide-react';
import type { Session } from '@/shared/types';
import { taskIdFromChip, type SpecPathChip } from '@/shared/specPaths';
import { useTasksStore } from '@/modules/tasks/store';
import {
  findExecutingTaskForSession,
  findWorktreeDoneTaskForSession,
} from '@/modules/tasks/openTask';
import { SpecChip } from './SpecChips';
import type { SessionPresentation } from '../sessionPresentation';

interface SessionPreviewProps {
  session: Session;
  presentation: SessionPresentation;
  /** Экранные координаты строки сессии в списке (для позиционирования справа). */
  anchorRect: DOMRect;
}

const TOOLTIP_WIDTH = 360;
const VIEWPORT_MARGIN = 8;
const TOOLTIP_GAP = 10;
const MAX_PREVIEW_TEXT = 700;

/**
 * Тултип-preview сессии справа от списка: что за задача/спека и какой
 * пользовательский текст был в первом запросе. Только для чтения
 * (`pointer-events-none`), не перехватывает наведение мыши.
 */
export function SessionPreview({ session, presentation, anchorRect }: SessionPreviewProps) {
  const tasks = useTasksStore((state) => state.tasks);
  const executingTask = findExecutingTaskForSession(tasks, session.id);
  const worktreeDoneTask = findWorktreeDoneTaskForSession(tasks, session.id);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState(() => ({
    left: anchorRect.right + TOOLTIP_GAP,
    top: anchorRect.top,
  }));

  useLayoutEffect(() => {
    const element = tooltipRef.current;
    const width = element?.offsetWidth || TOOLTIP_WIDTH;
    const height = element?.offsetHeight || 0;
    let left = anchorRect.right + TOOLTIP_GAP;
    if (left + width + VIEWPORT_MARGIN > window.innerWidth) {
      left = Math.max(VIEWPORT_MARGIN, anchorRect.left - width - TOOLTIP_GAP);
    }
    let top = anchorRect.top;
    if (height > 0 && top + height + VIEWPORT_MARGIN > window.innerHeight) {
      top = Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);
    }
    setPosition((previous) =>
      previous.left === left && previous.top === top ? previous : { left, top },
    );
  }, [anchorRect, session.id, presentation.title, presentation.plainText, presentation.chips.length, executingTask?.id, worktreeDoneTask?.id]);

  const previewText = useMemo(() => {
    const text = presentation.plainText;
    if (text.length <= MAX_PREVIEW_TEXT) return text;
    return `${text.slice(0, MAX_PREVIEW_TEXT)}…`;
  }, [presentation.plainText]);

  const findTask = (chip: SpecPathChip) => {
    const taskId = taskIdFromChip(chip);
    return (
      tasks.find((task) => task.id === taskId) ??
      tasks.find(
        (task) => `/${task.path}` === chip.token || task.path === chip.relativePath,
      )
    );
  };

  const taskHeaderTitles = presentation.taskChips
    .map((chip) => findTask(chip)?.title || chip.label)
    .filter(Boolean);
  const headerTitle =
    presentation.title ||
    (taskHeaderTitles.length > 0 ? taskHeaderTitles.join(', ') : '') ||
    presentation.plainText ||
    session.title ||
    'AI-сессия';

  return createPortal(
    <div
      ref={tooltipRef}
      data-session-preview="true"
      role="tooltip"
      style={{
        left: position.left,
        top: position.top,
        width: TOOLTIP_WIDTH,
        maxHeight: 'calc(100vh - 16px)',
      }}
      className="pointer-events-none fixed z-50 overflow-hidden rounded-lg border border-slate-700 bg-[#1e1f22] p-3 text-xs text-slate-200 shadow-2xl"
    >
      <div className="flex items-start gap-2 border-b border-slate-700/60 pb-2">
        <span className="min-w-0 flex-1 truncate font-medium text-slate-100" title={headerTitle}>
          {headerTitle}
        </span>
        {presentation.unread && (
          <span
            data-session-preview-unread="true"
            title="Непрочитанная сессия"
            className="flex shrink-0 items-center gap-1 rounded border border-blue-500/40 bg-blue-600/15 px-1.5 py-0.5 text-[10px] font-medium text-blue-300"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-blue-400" />
            непрочитано
          </span>
        )}
        {presentation.preparation && (
          <span className="flex shrink-0 items-center gap-1 rounded border border-teal-500/40 bg-teal-600/15 px-1.5 py-0.5 text-[10px] font-medium text-teal-300">
            <FileText size={10} />
            подготовка
          </span>
        )}
        {session.safeMode && (
          <span className="flex shrink-0 items-center gap-1 rounded border border-emerald-500/40 bg-emerald-600/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
            <ShieldCheck size={10} />
            sec
          </span>
        )}
        <span className="mt-1.5 flex shrink-0 items-center gap-1">
          {presentation.dots.map((dot) => (
            <span
              key={dot.kind}
              data-session-dot={dot.kind}
              className={`h-1.5 w-1.5 rounded-full ${dot.colorClass}`}
            />
          ))}
        </span>
      </div>

      <div className="mt-2 flex max-h-[60vh] flex-col gap-2.5 overflow-hidden">
        {executingTask && (
          <section
            data-session-preview-executing-task={executingTask?.id ?? undefined}
            className="flex flex-col gap-1 rounded border border-sky-500/40 bg-sky-950/30 px-2 py-1.5"
          >
            <div className="text-[10px] font-semibold uppercase tracking-wider text-sky-300">
              Выполняет задачу
            </div>
            <div
              data-session-executing-task={executingTask?.id ?? undefined}
              className="inline-flex min-w-0 items-center gap-1 self-start rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-left text-[11px] text-sky-100"
            >
              <ListTodo size={11} className="shrink-0" />
              <span className="truncate">
                {executingTask?.title || executingTask?.id}
              </span>
              <span className="shrink-0 font-mono text-[10px] text-sky-300">
                {executingTask?.id}
              </span>
            </div>
          </section>
        )}

        {worktreeDoneTask && (
          <section
            data-session-preview-worktree-done-task={worktreeDoneTask.id}
            data-task-worktree-done-session={session.id}
            className="flex flex-col gap-1 rounded border border-emerald-500/40 bg-violet-950/30 px-2 py-1.5"
          >
            <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
              <GitBranch size={10} className="text-violet-300" />
              <Check size={10} className="text-emerald-300" />
              Готово в отдельной ветке
            </div>
            <div
              data-session-worktree-done-task={worktreeDoneTask.id}
              className="inline-flex min-w-0 items-center gap-1 self-start rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-left text-[11px] text-emerald-100"
            >
              <ListTodo size={11} className="shrink-0" />
              <span className="truncate">
                {worktreeDoneTask.title || worktreeDoneTask.id}
              </span>
              <span className="shrink-0 font-mono text-[10px] text-emerald-300">
                {worktreeDoneTask.id}
              </span>
            </div>
            <div className="text-[11px] leading-snug text-emerald-200/80">
              Ветка{' '}
              <span className="font-mono">
                {worktreeDoneTask.worktreeDone?.branch}
              </span>{' '}
              ещё не вмержена: файл задачи в worktree отмечен done.
            </div>
          </section>
        )}

        {presentation.preparation && (
          <section
            data-session-preparation="true"
            className="rounded border border-teal-500/30 bg-teal-600/10 px-2 py-1.5 text-[11px] leading-snug text-teal-200"
          >
            Сессия в режиме подготовки к работе: задача не выполняется и код проекта не меняется —
            для черновика актуализируется задача и при необходимости спецификация, для
            выполненной задачи можно изучить/перепроверить результат или задать вопрос по ней.
          </section>
        )}
        {presentation.worktree && (
          <section className="flex flex-col gap-1">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Отдельная ветка (worktree)
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px]">
              <GitBranch size={11} className="shrink-0 text-violet-300" />
              <span className="min-w-0 break-all font-mono text-slate-200">
                {presentation.worktree.branch}
              </span>
              <span
                className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] ${
                  presentation.worktreeActive
                    ? 'border-violet-500/50 bg-violet-600/20 text-violet-200'
                    : presentation.worktreeMissing
                      ? 'border-rose-500/50 bg-rose-600/20 text-rose-200'
                      : 'border-slate-700 bg-white/5 text-slate-400'
                }`}
              >
                {presentation.worktreeActive
                  ? 'не вмержена'
                  : presentation.worktreeMissing
                    ? 'ветка потеряна'
                    : 'вмержена'}
              </span>
            </div>
            <div
              data-session-worktree-origin={presentation.worktreeOrigin ?? undefined}
              className={`text-[11px] leading-snug ${
                presentation.worktreeOrigin === 'task' ? 'text-violet-300' : 'text-slate-400'
              }`}
            >
              {presentation.worktreeOrigin === 'task' ? (
                <>
                  Включена задачей{' '}
                  <span className="font-mono">{presentation.worktree.taskId}</span> (флаг
                  «Отдельная ветка»)
                </>
              ) : (
                'Включена вручную пользователем в композере'
              )}
            </div>
            <div className="text-[11px] leading-snug text-slate-500">
              {presentation.worktree.baseBranch
                ? `Основная ветка: ${presentation.worktree.baseBranch}`
                : 'Основная ветка не определена'}
            </div>
          </section>
        )}

        {presentation.taskChips.length > 0 && (
          <section className="flex flex-col gap-1">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              {presentation.taskChips.length > 1
                ? `Задачи (${presentation.taskChips.length})`
                : 'Задача'}
            </div>
            <ul className="flex flex-col gap-1.5">
              {presentation.taskChips.map((chip) => {
                const task = findTask(chip);
                return (
                  <li key={chip.token} className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex min-w-0 flex-wrap items-center gap-1">
                      <SpecChip chip={chip} interactive={false} />
                    </div>
                    <div className="break-words text-[11px] leading-snug text-slate-400">
                      {task ? (
                        <>
                          <span className="font-mono">{task.id}</span>
                          <span>
                            {' '}
                            · {task.status} · приоритет {task.priority}
                          </span>
                          {task.worktree && (
                            <span className="text-violet-300"> · отдельная ветка</span>
                          )}
                          {task.status !== 'done' &&
                            task.status !== 'in-progress' &&
                            task.worktreeDone && (
                              <span className="text-emerald-300">
                                {' '}
                                · готово в ветке {task.worktreeDone.branch}
                              </span>
                            )}
                          {task.spec.length > 0 && (
                            <span> · спеки: {task.spec.join(', ')}</span>
                          )}
                        </>
                      ) : (
                        <span className="font-mono">{chip.relativePath}</span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {presentation.specChips.length > 0 && (
          <section className="flex flex-col gap-1">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              {presentation.specChips.length > 1
                ? `Спецификация (${presentation.specChips.length})`
                : 'Спецификация'}
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              {presentation.specChips.map((chip) => (
                <SpecChip key={chip.token} chip={chip} interactive={false} />
              ))}
            </div>
          </section>
        )}

        {previewText && (
          <section className="flex flex-col gap-1">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              Текст запроса
            </div>
            <div className="whitespace-pre-wrap break-words text-[12px] leading-relaxed text-slate-300">
              {previewText}
            </div>
          </section>
        )}

        {presentation.taskChips.length === 0 &&
          presentation.specChips.length === 0 &&
          !previewText && (
            <div className="text-[11px] text-slate-500">Первого сообщения пока нет.</div>
          )}
      </div>
    </div>,
    document.body,
  );
}
