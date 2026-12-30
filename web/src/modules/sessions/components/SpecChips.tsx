import { FileText, Folder, X } from 'lucide-react';
import { splitSpecSegments, type SpecPathChip } from '@/shared/specPaths';

interface SpecChipProps {
  chip: SpecPathChip;
  onRemove?: () => void;
}

/**
 * Чип пути `.spec/`: для файла показывает раздел (директорию), в котором он
 * лежит (`раздел / файл`), для каталога — только его имя.
 */
export function SpecChip({ chip, onRemove }: SpecChipProps) {
  return (
    <span
      className="spec-chip"
      title={chip.relativePath}
      data-spec-token={chip.token}
    >
      {chip.directoryLabel ? (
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
      <span className="spec-chip-text">{chip.label}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={`Убрать ${chip.label}`}
          title={`Убрать ${chip.label}`}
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

/** Текст с инлайн-чипами `/.spec/...` в любом месте (сообщения пользователя). */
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
