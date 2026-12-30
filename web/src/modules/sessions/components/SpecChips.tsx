import { FileText, Folder, ListTodo, X } from 'lucide-react';
import { splitSpecSegments, taskIdFromChip, type SpecPathChip } from '@/shared/specPaths';
import { useTasksStore } from '@/modules/tasks/store';

interface SpecChipProps {
  chip: SpecPathChip;
  onRemove?: () => void;
}

/**
 * Чип `.spec/` или файла задачи: для файла спецификации показывает раздел
 * (`раздел / файл`), для каталога — только его имя, для задачи — её заголовок.
 */
export function SpecChip({ chip, onRemove }: SpecChipProps) {
  const taskTitle = useTasksStore((state) => {
    if (chip.kind !== 'task') return undefined;
    const taskId = taskIdFromChip(chip);
    const match =
      state.tasks.find((task) => task.id === taskId) ??
      state.tasks.find(
        (task) => `/${task.path}` === chip.token || task.path === chip.relativePath,
      );
    return match ? match.title || match.id : undefined;
  });
  const label = chip.kind === 'task' ? taskTitle || chip.label : chip.label;
  return (
    <span
      className={`spec-chip${chip.kind === 'task' ? ' spec-chip-task' : ''}`}
      title={chip.relativePath}
      data-spec-token={chip.token}
      data-spec-token-kind={chip.kind}
    >
      {chip.kind === 'task' ? (
        <ListTodo size={12} aria-hidden="true" />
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
