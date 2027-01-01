import { Check, FileText, Folder, GitBranch, ListTodo, Loader2, X } from 'lucide-react';
import { splitSpecSegments, taskIdFromChip, type SpecPathChip } from '@/shared/specPaths';
import { taskStatusLabel } from '@/shared/types';
import { useTasksStore } from '@/modules/tasks/store';
import { openSessionById } from '@/modules/sessions/openSession';

interface SpecChipProps {
  chip: SpecPathChip;
  onRemove?: () => void;
  /** Кликабельность признака «готово в ветке» (в строке списка сессий и preview чип неинтерактивен). */
  interactive?: boolean;
}

/**
 * Чип `.spec/` или файла задачи: для файла спецификации показывает раздел
 * (`раздел / файл`), для каталога — только его имя, для задачи — её заголовок
 * и признак «В работе», если задачу прямо сейчас выполняет AI-сессия.
 */
export function SpecChip({ chip, onRemove, interactive = true }: SpecChipProps) {
  const task = useTasksStore((state) => {
    if (chip.kind !== 'task') return null;
    const taskId = taskIdFromChip(chip);
    return (
      state.tasks.find((item) => item.id === taskId) ??
      state.tasks.find(
        (item) => `/${item.path}` === chip.token || item.path === chip.relativePath,
      ) ??
      null
    );
  });
  const label = chip.kind === 'task' ? task?.title || task?.id || chip.label : chip.label;
  const inProgress = chip.kind === 'task' && task?.status === 'in-progress';
  const worktreeDone =
    chip.kind === 'task' &&
    task &&
    task.status !== 'done' &&
    !inProgress &&
    task.worktreeDone
      ? task.worktreeDone
      : null;
  const worktreeDoneSessionTitle = worktreeDone
    ? worktreeDone.sessionTitle || worktreeDone.sessionId
    : '';
  const clickableWorktreeDone = Boolean(worktreeDone && !onRemove && interactive);
  return (
    <span
      className={`spec-chip${chip.kind === 'task' ? ' spec-chip-task' : ''}${
        inProgress ? ' spec-chip-in-progress' : ''
      }${worktreeDone ? ' spec-chip-worktree-done' : ''}${
        clickableWorktreeDone ? ' cursor-pointer' : ''
      }`}
      title={
        chip.kind === 'task'
          ? inProgress
            ? `${chip.relativePath} — ${taskStatusLabel('in-progress')}${
                task?.executingSession
                  ? `: ${task.executingSession.title || task.executingSession.id}`
                  : ''
              }`
            : worktreeDone
              ? `${chip.relativePath} — готово в отдельной ветке ${worktreeDone.branch}: выполнила AI-сессия «${worktreeDoneSessionTitle}» (${worktreeDone.sessionId}). Ветка ещё не вмержена.${
                  clickableWorktreeDone ? ' Открыть сессию.' : ''
                }`
              : chip.relativePath
          : chip.relativePath
      }
      role={clickableWorktreeDone ? 'button' : undefined}
      tabIndex={clickableWorktreeDone ? 0 : undefined}
      onClick={
        clickableWorktreeDone && worktreeDone
          ? (event) => {
              event.stopPropagation();
              openSessionById(worktreeDone.sessionId);
            }
          : undefined
      }
      onKeyDown={
        clickableWorktreeDone && worktreeDone
          ? (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                event.stopPropagation();
                openSessionById(worktreeDone.sessionId);
              }
            }
          : undefined
      }
      data-spec-token={chip.token}
      data-spec-token-kind={chip.kind}
      data-task-status={chip.kind === 'task' && task ? task.status : undefined}
      data-task-worktree-done={worktreeDone ? 'true' : undefined}
      data-task-worktree-done-session={worktreeDone?.sessionId ?? undefined}
      data-task-open-session={clickableWorktreeDone ? worktreeDone?.sessionId : undefined}
    >
      {chip.kind === 'task' ? (
        inProgress ? (
          <Loader2 size={12} aria-hidden="true" className="spec-chip-spin" />
        ) : worktreeDone ? (
          <>
            <GitBranch size={12} aria-hidden="true" />
            <Check size={9} aria-hidden="true" className="spec-chip-worktree-check" />
          </>
        ) : (
          <ListTodo size={12} aria-hidden="true" />
        )
      ) : chip.directoryLabel ? (
        <>
          <span
            className="spec-chip-dir"
            title={`Раздел: ${chip.directoryLabel}`}
          >
            <Folder size={12} aria-hidden="true" />
            <span className="spec-chip-text">{chip.directoryLabel}</span>
          </span>
          <span className="spec-chip-sep">/</span>
          <FileText size={12} aria-hidden="true" />
        </>
      ) : chip.isDirectory ? (
        <Folder size={12} aria-hidden="true" />
      ) : (
        <FileText size={12} aria-hidden="true" />
      )}
      <span className="spec-chip-text">{label}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={`Убрать ${label}`}
          title={`Убрать ${label}`}
          onClick={onRemove}
          className="spec-chip-remove"
        >
          <X size={10} />
        </button>
      )}
    </span>
  );
}

interface SpecTokenTextProps {
  value: string;
  className?: string;
}

/** Текст с инлайн-чипами `/.spec/...` и `/.task-manager/...` в любом месте. */
export function SpecTokenText({ value, className }: SpecTokenTextProps) {
  const segments = splitSpecSegments(value);
  return (
    <div className={className}>
      {segments.map((segment, index) =>
        segment.type === 'text' ? (
          <span key={index}>{segment.text}</span>
        ) : (
          <SpecChip key={`${segment.chip.token}:${index}`} chip={segment.chip} />
        ),
      )}
    </div>
  );
}
