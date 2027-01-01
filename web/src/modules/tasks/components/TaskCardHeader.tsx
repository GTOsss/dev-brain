import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Clock,
  ExternalLink,
  FileText,
  GitBranch,
  Link2,
  Loader2,
  Trash2,
} from 'lucide-react';
import { TaskDateText } from './TaskDateMeta';
import {
  TASK_STATUSES,
  TASK_STATUS_LABELS,
  TASK_TYPES,
  type ProjectTask,
  type TaskStatus,
  type TaskType,
} from '@/shared/types';
import { formatSpecPath } from '@/shared/specPaths';
import { useProjectsStore } from '@/modules/projects/store';
import { useWorkspaceStore } from '@/modules/workspace/store';
import {
  resolveSpecLink,
  useSpecStore,
} from '@/modules/spec';
import { useTasksStore } from '../store';
import { priorityToneClass, taskStatusToneClass } from '../taskView';
import { openSessionById } from '@/modules/sessions/openSession';
import { TaskDeleteConfirmDialog } from './TaskDeleteConfirmDialog';

export function TaskCardHeader({ task }: { task: ProjectTask }) {
  const activeProjectId = useProjectsStore((state) => state.activeProjectId);
  const specSections = useSpecStore((state) => state.sections);
  const loadSpec = useSpecStore((state) => state.load);
  const changeStatus = useTasksStore((state) => state.changeStatus);
  const setTaskWorktree = useTasksStore((state) => state.setTaskWorktree);
  const updateTaskMeta = useTasksStore((state) => state.updateTaskMeta);
  const deleteTask = useTasksStore((state) => state.deleteTask);
  const [scopeDraft, setScopeDraft] = useState(task.scope ?? '');
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const deleteInFlightRef = useRef(false);
  const deleteButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (activeProjectId) void loadSpec(activeProjectId);
  }, [activeProjectId, loadSpec]);

  useEffect(() => {
    setScopeDraft(task.scope ?? '');
  }, [task.id, task.scope]);

  useEffect(() => {
    setDeleteConfirmOpen(false);
    setDeleteBusy(false);
    deleteInFlightRef.current = false;
  }, [task.id]);

  const commitScope = () => {
    const next = scopeDraft.trim();
    const current = task.scope ?? '';
    if (next === current) return;
    void updateTaskMeta(task.id, { scope: next || null }).catch(() => undefined);
  };

  const confirmDelete = async () => {
    if (!deleteConfirmOpen || deleteBusy || deleteInFlightRef.current) return;
    deleteInFlightRef.current = true;
    setDeleteBusy(true);
    try {
      await deleteTask(task.id);
    } finally {
      deleteInFlightRef.current = false;
      setDeleteBusy(false);
      setDeleteConfirmOpen(false);
    }
  };

  const done = task.status === 'done';
  const inProgress = task.status === 'in-progress';
  const executingSession = task.executingSession ?? null;
  // Приоритет индикаторов: `done` основной папки → скрыт, активный прогон →
  // «В работе» (`in-progress`), иначе — «Готово в ветке» (`worktreeDone`).
  const worktreeDone =
    !done && !inProgress && task.worktreeDone ? task.worktreeDone : null;
  const worktreeDoneSessionTitle = worktreeDone
    ? worktreeDone.sessionTitle || worktreeDone.sessionId
    : '';
  const hasExternalLink = Boolean(task.externalUrl);

  const openSpecPath = (specPath: string) => {
    const resolved = resolveSpecLink(specSections, specPath);
    if (!resolved) return;
    void useTasksStore.getState().selectTask(null);
    const workspace = useWorkspaceStore.getState();
    workspace.setTasksSidebarView('all');
    workspace.setTasksMainView('spec');
    workspace.setPanel('tasks');
    void useSpecStore.getState().openPath(specPath);
  };

  return (
    <>
    <div
      data-task-card-header="true"
      className="flex shrink-0 flex-col gap-2 border-b border-black/40 bg-[#2b2d30] px-4 py-2.5"
    >
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          role="checkbox"
          aria-checked={done}
          title={done ? 'Вернуть в работу (ready)' : 'Отметить выполненной'}
          onClick={() => {
            void changeStatus(task.id).catch(() => undefined);
          }}
          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
            done
              ? 'border-emerald-400/70 bg-emerald-500/30 text-emerald-200'
              : 'border-slate-500 text-transparent hover:border-blue-400 hover:bg-blue-500/20'
          }`}
        >
          <Check size={11} />
        </button>
        <span
          className={`min-w-0 flex-1 truncate text-sm font-medium ${
            done ? 'text-slate-400' : 'text-slate-100'
          }`}
          title={task.title}
        >
          {task.title || task.id}
        </span>
        <span
          title={`Приоритет ${task.priority} из 10`}
          className={`shrink-0 rounded border px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${priorityToneClass(
            task.priority,
          )}`}
        >
          Приоритет {task.priority}
        </span>
        {inProgress &&
          (executingSession ? (
            <button
              type="button"
              data-task-executing-session={executingSession.id}
              title={`in-progress: выполняет AI-сессия «${executingSession.title || executingSession.id}» (${executingSession.id}). Открыть сессию.`}
              onClick={() => openSessionById(executingSession.id)}
              className="inline-flex max-w-[280px] shrink-0 items-center gap-1 rounded border border-sky-400/60 bg-sky-500/20 px-1.5 py-0.5 text-[11px] font-medium text-sky-100 transition hover:bg-sky-500/35 hover:text-white"
            >
              <Loader2 size={11} className="shrink-0 animate-spin" />
              <span className="truncate">
                in-progress: {executingSession.title || executingSession.id}
              </span>
              <ArrowUpRight size={11} className="shrink-0" />
            </button>
          ) : (
            <span
              data-task-executing-session="true"
              className="inline-flex shrink-0 items-center gap-1 rounded border border-sky-400/60 bg-sky-500/20 px-1.5 py-0.5 text-[11px] font-medium text-sky-100"
            >
              <Loader2 size={11} className="animate-spin" />
              in-progress
            </span>
          ))}
        {worktreeDone && (
          <button
            type="button"
            data-task-worktree-done="true"
            data-task-worktree-done-session={worktreeDone.sessionId}
            data-task-open-session={worktreeDone.sessionId}
            title={`Готово в отдельной ветке ${worktreeDone.branch}: выполнила AI-сессия «${worktreeDoneSessionTitle}» (${worktreeDone.sessionId}). Ветка ещё не вмержена. Открыть сессию.`}
            onClick={() => openSessionById(worktreeDone.sessionId)}
            className="inline-flex max-w-[280px] shrink-0 items-center gap-1 rounded border border-emerald-400/60 bg-violet-600/20 px-1.5 py-0.5 text-[11px] font-medium text-emerald-100 transition hover:bg-emerald-500/30 hover:text-white"
          >
            <GitBranch size={11} className="shrink-0 text-violet-300" />
            <Check size={10} className="shrink-0 text-emerald-300" />
            <span className="truncate">
              Готово в ветке: {worktreeDoneSessionTitle}
            </span>
            <ArrowUpRight size={11} className="shrink-0" />
          </button>
        )}
        <span className="inline-flex shrink-0 items-center gap-1">
          <select
            data-task-type={task.type}
            value={task.type}
            title="Тип коммита (Conventional Commits)"
            aria-label="Тип задачи (Conventional Commits)"
            onChange={(event) => {
              void updateTaskMeta(task.id, {
                type: event.target.value as TaskType,
              }).catch(() => undefined);
            }}
            className="rounded border border-slate-700 bg-[#1e1f22] px-1.5 py-0.5 text-[11px] text-slate-200 outline-none focus:border-blue-500"
          >
            {TASK_TYPES.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
          <input
            data-task-scope={task.scope ?? ''}
            value={scopeDraft}
            placeholder="scope"
            title="Scope коммита (Conventional Commits): worktree, git, tasks, ui…"
            aria-label="Scope задачи (Conventional Commits)"
            spellCheck={false}
            onChange={(event) => setScopeDraft(event.target.value)}
            onBlur={commitScope}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.currentTarget.blur();
              } else if (event.key === 'Escape') {
                setScopeDraft(task.scope ?? '');
                event.currentTarget.blur();
              }
            }}
            className="w-24 rounded border border-slate-700 bg-[#1e1f22] px-1.5 py-0.5 font-mono text-[11px] text-slate-200 outline-none placeholder:text-slate-600 focus:border-blue-500"
          />
        </span>
        <select
          data-task-status={task.status}
          value={task.status}
          title={
            (task.status === 'draft'
              ? 'draft: harness не выполняет задачу — сначала сверьтесь со спецификацией и причешите её по skill task'
              : task.status === 'ready'
                ? 'ready: harness выполняет задачу (и worktree, если включён)'
                : task.status === 'in-progress'
                  ? executingSession
                    ? `in-progress: задачу выполняет AI-сессия «${executingSession.title || executingSession.id}». Статус снимается автоматически после завершения; можно отметить done`
                    : 'in-progress: статус выставляется автоматически, пока задачу выполняет AI-сессия'
                  : 'done: задача выполнена') +
            (worktreeDone
              ? `. Готово в отдельной ветке ${worktreeDone.branch} (сессия «${worktreeDoneSessionTitle}», ${worktreeDone.sessionId}): ветка ещё не вмержена`
              : '')
          }
          aria-label="Статус задачи"
          onChange={(event) => {
            void changeStatus(task.id, event.target.value as TaskStatus).catch(() => undefined);
          }}
          className={`shrink-0 rounded border px-1.5 py-0.5 text-[11px] outline-none focus:border-blue-500 ${taskStatusToneClass(
            task.status,
          )}`}
        >
          {TASK_STATUSES.map((status) => (
            <option
              key={status}
              value={status}
              disabled={status === 'in-progress'}
              className="bg-[#1e1f22] text-slate-200"
            >
              {TASK_STATUS_LABELS[status]}
            </option>
          ))}
        </select>
        <button
          type="button"
          role="checkbox"
          aria-checked={task.worktree}
          data-task-worktree={task.worktree ? 'true' : 'false'}
          title={
            task.worktree
              ? task.status === 'ready'
                ? 'Задача выполняется в отдельной git-ветке (worktree): сессия с этой задачей получит свою ветку, которую нужно влить обратно одним squash-коммитом'
                : 'Отдельная ветка (worktree) срабатывает только для задачи в статусе «ready»'
              : 'Выполнять задачу в отдельной git-ветке (worktree), чтобы не было конфликтов с основной веткой'
          }
          onClick={() => {
            void setTaskWorktree(task.id, !task.worktree).catch(() => undefined);
          }}
          className={`flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] transition ${
            task.worktree
              ? 'border-violet-400/70 bg-violet-500/25 text-violet-100 hover:bg-violet-500/35'
              : 'border-slate-700 bg-[#1e1f22] text-slate-400 hover:border-violet-500/50 hover:text-violet-200'
          }`}
        >
          <span
            className={`flex h-3 w-3 shrink-0 items-center justify-center rounded border ${
              task.worktree
                ? 'border-violet-300 bg-violet-500/50 text-white'
                : 'border-slate-500 text-transparent'
            }`}
          >
            <Check size={9} />
          </span>
          <GitBranch size={11} className="shrink-0" />
          Отдельная ветка
        </button>
        <button
          ref={deleteButtonRef}
          type="button"
          title="Удалить задачу"
          aria-label="Удалить задачу"
          onClick={() => setDeleteConfirmOpen(true)}
          className="rounded p-1 text-slate-400 transition hover:bg-red-500/15 hover:text-red-300"
        >
          <Trash2 size={13} />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
        <TaskDateText
          iso={task.createdAt}
          label="Создана"
          icon={<Clock size={11} />}
        />
        <TaskDateText iso={task.updatedAt} label="Изменена" />
        <span className="inline-flex items-center gap-1">
          {task.source === 'local' ? (
            <>Файл: {task.path}</>
          ) : (
            <>
              Источник: {task.source}
              {hasExternalLink && (
                <a
                  href={task.externalUrl ?? '#'}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300"
                  title={task.externalUrl ?? ''}
                >
                  {task.externalId || 'ссылка'} <ExternalLink size={10} />
                </a>
              )}
            </>
          )}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-slate-500">
          <Link2 size={12} />
          Спецификация:
        </span>
        {task.spec.length === 0 ? (
          <span className="text-[11px] text-slate-500">не привязана</span>
        ) : (
          task.spec.map((specPath) => {
            const resolved = resolveSpecLink(specSections, specPath);
            const label = formatSpecPath(specPath);
            return resolved ? (
              <button
                key={specPath}
                type="button"
                title={`Открыть в разделе «Спецификация»: ${specPath}`}
                onClick={() => openSpecPath(specPath)}
                className="inline-flex max-w-full items-center gap-1 rounded border border-blue-500/40 bg-blue-600/15 px-1.5 py-0.5 text-[11px] text-blue-200 transition hover:border-blue-400 hover:bg-blue-600/30 hover:text-white"
              >
                <FileText size={11} className="shrink-0" />
                <span className="truncate">{label}</span>
              </button>
            ) : (
              <span
                key={specPath}
                title={`Путь не найден в текущей .spec/: ${specPath}`}
                className="inline-flex max-w-full items-center gap-1 rounded border border-amber-500/40 bg-amber-950/20 px-1.5 py-0.5 text-[11px] text-amber-200/80"
              >
                <FileText size={11} className="shrink-0" />
                <span className="truncate line-through">{label}</span>
              </span>
            );
          })
        )}
      </div>
    </div>
    {deleteConfirmOpen && (
      <TaskDeleteConfirmDialog
        task={task}
        busy={deleteBusy}
        returnFocusRef={deleteButtonRef}
        onCancel={() => {
          if (deleteBusy) return;
          setDeleteConfirmOpen(false);
        }}
        onConfirm={() => void confirmDelete()}
      />
    )}
    </>
  );
}
