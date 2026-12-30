import { memo, type RefObject, type UIEventHandler } from 'react';
import { FileText } from 'lucide-react';
import { MarkdownContent } from '@/shared/ui/MarkdownContent';

interface MarkdownPreviewProps {
  content: string;
  /** Прокручиваемый контейнер превью (для программной прокрутки, напр. Shift+стрелки в SpecPicker). */
  scrollContainerRef?: RefObject<HTMLDivElement | null>;
  /** Событие прокрутки контейнера превью (используется синхронизацией скролла в редакторе). */
  onScroll?: UIEventHandler<HTMLDivElement>;
  /** Крупный вариант для спецификации в объединённом разделе `Alt+3`; дефолт не меняет редактор. */
  variant?: 'default' | 'large';
}

/**
 * Превью Markdown-файла в редакторе.
 * Использует тот же рендерер, что и ответы ассистента (GFM, таблицы, code highlight).
 */
export const MarkdownPreview = memo(function MarkdownPreview({
  content,
  scrollContainerRef,
  onScroll,
  variant = 'default',
}: MarkdownPreviewProps) {
  const isLarge = variant === 'large';
  return (
    <div
      ref={scrollContainerRef}
      onScroll={onScroll}
      data-markdown-preview="true"
      data-spec-preview-scroll={isLarge ? 'true' : undefined}
      className={`h-full w-full overflow-auto bg-[#1d1d26] ${
        isLarge ? 'px-8 py-6' : 'px-6 py-5'
      }`}
    >
      {content.trim() ? (
        <div className={`mx-auto ${isLarge ? 'max-w-5xl' : 'max-w-4xl'}`}>
          <MarkdownContent content={content} size={isLarge ? 'large' : 'default'} />
        </div>
      ) : (
        <div className="flex h-full flex-col items-center justify-center gap-2 text-slate-500">
          <FileText size={isLarge ? 28 : 24} />
          <span className={isLarge ? 'text-sm' : 'text-xs'}>Документ пуст</span>
        </div>
      )}
    </div>
  );
});
