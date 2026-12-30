import { memo, type RefObject } from 'react';
import { FileText } from 'lucide-react';
import { MarkdownContent } from '@/shared/ui/MarkdownContent';

interface MarkdownPreviewProps {
  content: string;
  /** Прокручиваемый контейнер превью (для программной прокрутки, напр. Shift+стрелки в SpecPicker). */
  scrollContainerRef?: RefObject<HTMLDivElement>;
}

/**
 * Превью Markdown-файла в редакторе.
 * Использует тот же рендерер, что и ответы ассистента (GFM, таблицы, code highlight).
 */
export const MarkdownPreview = memo(function MarkdownPreview({
  content,
  scrollContainerRef,
}: MarkdownPreviewProps) {
  return (
    <div ref={scrollContainerRef} className="h-full w-full overflow-auto bg-[#1d1d26] px-6 py-5">
      {content.trim() ? (
        <div className="mx-auto max-w-4xl">
          <MarkdownContent content={content} />
        </div>
      ) : (
        <div className="flex h-full flex-col items-center justify-center gap-2 text-slate-500">
          <FileText size={24} />
          <span className="text-xs">Документ пуст</span>
        </div>
      )}
    </div>
  );
});
