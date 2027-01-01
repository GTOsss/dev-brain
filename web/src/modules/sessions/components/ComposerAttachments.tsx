import { FileText, Image as ImageIcon, Loader2, X } from 'lucide-react';
import type { SessionAttachmentMeta } from '@/shared/types';
import { formatAttachmentSize } from '../attachments';
import { useAttachmentObjectUrl } from '../useAttachmentObjectUrl';

export interface ComposerAttachmentItem extends Omit<SessionAttachmentMeta, 'id'> {
  /** Идентификатор на сервере (появляется после завершения загрузки). */
  id?: string;
  /** Временный ключ чипа в черновике (до/после загрузки). */
  localId: string;
  /** Файл ещё загружается на сервер. */
  uploading?: boolean;
  /** Локальный object URL превью картинки (владелец — SessionComposer). */
  previewUrl?: string | null;
}

interface ComposerAttachmentsProps {
  sessionId: string;
  attachments: ComposerAttachmentItem[];
  errors: string[];
  disabled?: boolean;
  onRemove: (localId: string) => void;
}

function ComposerAttachmentChip({
  sessionId,
  item,
  disabled,
  onRemove,
}: {
  sessionId: string;
  item: ComposerAttachmentItem;
  disabled?: boolean;
  onRemove: (localId: string) => void;
}) {
  const needsServerPreview = item.kind === 'image' && !item.previewUrl && Boolean(item.id);
  const { url: fetchedUrl } = useAttachmentObjectUrl(
    sessionId,
    item.id,
    needsServerPreview,
  );
  const previewUrl = item.previewUrl ?? fetchedUrl;
  const title = `${item.name} · ${formatAttachmentSize(item.size)}`;
  return (
    <div
      data-composer-attachment="true"
      data-attachment-id={item.id ?? ''}
      data-attachment-name={item.name}
      data-attachment-kind={item.kind}
      data-attachment-uploading={item.uploading ? 'true' : undefined}
      title={title}
      className="flex max-w-[260px] items-center gap-2 rounded-lg border border-slate-700 bg-[#2b2d30] py-1 pl-1.5 pr-1 text-xs text-slate-200"
    >
      {item.kind === 'image' ? (
        previewUrl ? (
          <img
            src={previewUrl}
            alt={item.name}
            className="h-8 w-8 shrink-0 rounded object-cover"
          />
        ) : (
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-[#1e1f22] text-slate-400">
            <ImageIcon size={14} aria-hidden="true" />
          </span>
        )
      ) : (
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-[#1e1f22] text-slate-400">
          <FileText size={14} aria-hidden="true" />
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate" title={item.name}>
          {item.name}
        </span>
        <span className="text-[10px] text-slate-400">
          {item.uploading ? 'Загрузка…' : formatAttachmentSize(item.size)}
        </span>
      </span>
      {item.uploading ? (
        <Loader2 size={12} className="shrink-0 animate-spin text-slate-400" aria-hidden="true" />
      ) : null}
      <button
        type="button"
        data-composer-attachment-remove="true"
        aria-label={`Убрать ${item.name}`}
        title={`Убрать ${item.name}`}
        disabled={disabled}
        onClick={() => onRemove(item.localId)}
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-slate-400 transition hover:bg-slate-700/60 hover:text-slate-100 disabled:cursor-default disabled:opacity-50"
      >
        <X size={11} />
      </button>
    </div>
  );
}

/** Чипы вложений и ошибок прикрепления внутри контейнера композера. */
export function ComposerAttachments({
  sessionId,
  attachments,
  errors,
  disabled = false,
  onRemove,
}: ComposerAttachmentsProps) {
  if (attachments.length === 0 && errors.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      {attachments.length > 0 && (
        <div
          data-composer-attachments="true"
          className="flex flex-wrap items-center gap-1.5"
        >
          {attachments.map((item) => (
            <ComposerAttachmentChip
              key={item.localId}
              sessionId={sessionId}
              item={item}
              disabled={disabled}
              onRemove={onRemove}
            />
          ))}
        </div>
      )}
      {errors.length > 0 && (
        <div
          data-composer-attachment-error="true"
          className="rounded-lg border border-red-500/40 bg-red-950/40 px-2.5 py-1 text-[11px] leading-snug text-red-300"
        >
          {errors.map((error, index) => (
            <div key={`${index}-${error}`}>{error}</div>
          ))}
        </div>
      )}
    </div>
  );
}
