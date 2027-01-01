import { useEffect, useState, type MouseEvent } from 'react';
import { File, FileText, Loader2, X } from 'lucide-react';
import type { SessionAttachmentMeta } from '@/shared/types';
import { formatAttachmentSize } from '../attachments';
import { downloadSessionAttachment } from '../attachmentsApi';
import { useAttachmentObjectUrl } from '../useAttachmentObjectUrl';

interface MessageAttachmentsProps {
  sessionId: string;
  attachments: SessionAttachmentMeta[];
}

function ImageAttachment({
  sessionId,
  attachment,
  onEnlarge,
}: {
  sessionId: string;
  attachment: SessionAttachmentMeta;
  onEnlarge: (attachment: SessionAttachmentMeta, url: string) => void;
}) {
  const { url, loading, error } = useAttachmentObjectUrl(sessionId, attachment.id, true);
  return (
    <button
      type="button"
      data-message-attachment="true"
      data-message-attachment-image="true"
      data-attachment-id={attachment.id}
      data-attachment-name={attachment.name}
      data-attachment-kind={attachment.kind}
      title={`${attachment.name} · ${formatAttachmentSize(attachment.size)} — открыть`}
      onClick={() => {
        if (url) onEnlarge(attachment, url);
      }}
      className="group flex max-w-[220px] items-center overflow-hidden rounded-lg border border-blue-400/30 bg-blue-950/30 text-left transition hover:border-blue-300/60"
    >
      {url ? (
        <img
          src={url}
          alt={attachment.name}
          className="max-h-40 max-w-[220px] object-contain"
        />
      ) : (
        <span className="flex h-20 w-32 items-center justify-center text-blue-200/70">
          {loading ? (
            <Loader2 size={16} className="animate-spin" aria-hidden="true" />
          ) : (
            <FileText size={16} aria-hidden="true" />
          )}
        </span>
      )}
      {error && (
        <span className="px-2 py-1 text-[10px] text-red-300">Не удалось загрузить</span>
      )}
    </button>
  );
}

/** Вложения в пузыре пользовательского сообщения (история и live). */
export function MessageAttachments({ sessionId, attachments }: MessageAttachmentsProps) {
  const [enlarged, setEnlarged] = useState<{
    attachment: SessionAttachmentMeta;
    url: string;
  } | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enlarged) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setEnlarged(null);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [enlarged]);

  if (attachments.length === 0) return null;

  const handleDownload = async (attachment: SessionAttachmentMeta) => {
    if (downloadingId) return;
    setError(null);
    setDownloadingId(attachment.id);
    try {
      await downloadSessionAttachment(sessionId, attachment.id, attachment.name);
    } catch {
      setError(`Не удалось скачать «${attachment.name}»`);
    } finally {
      setDownloadingId(null);
    }
  };

  const handleBackdropClick = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) setEnlarged(null);
  };

  return (
    <div data-message-attachments="true" className="mt-2 flex flex-col gap-1.5">
      <div className="flex flex-wrap items-start gap-2">
        {attachments.map((attachment) =>
          attachment.kind === 'image' ? (
            <ImageAttachment
              key={attachment.id}
              sessionId={sessionId}
              attachment={attachment}
              onEnlarge={(item, url) => setEnlarged({ attachment: item, url })}
            />
          ) : (
            <button
              key={attachment.id}
              type="button"
              data-message-attachment="true"
              data-message-attachment-file="true"
              data-attachment-id={attachment.id}
              data-attachment-name={attachment.name}
              data-attachment-kind={attachment.kind}
              title={`${attachment.name} · ${formatAttachmentSize(attachment.size)} — скачать`}
              onClick={() => void handleDownload(attachment)}
              className="flex max-w-[260px] items-center gap-2 rounded-lg border border-blue-400/30 bg-blue-950/30 px-2.5 py-1.5 text-left text-xs text-blue-50 transition hover:border-blue-300/60"
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded bg-blue-500/20 text-blue-200">
                {downloadingId === attachment.id ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : attachment.kind === 'file' ? (
                  <File size={14} aria-hidden="true" />
                ) : (
                  <FileText size={14} aria-hidden="true" />
                )}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate" title={attachment.name}>
                  {attachment.name}
                </span>
                <span className="text-[10px] text-blue-200/70">
                  {formatAttachmentSize(attachment.size)}
                </span>
              </span>
            </button>
          ),
        )}
      </div>
      {error && <div className="text-[11px] text-red-300">{error}</div>}
      {enlarged && (
        <div
          data-message-attachment-enlarged="true"
          role="dialog"
          aria-modal="true"
          aria-label={enlarged.attachment.name}
          onClick={handleBackdropClick}
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-6"
        >
          <div className="relative max-h-full max-w-full">
            <img
              src={enlarged.url}
              alt={enlarged.attachment.name}
              className="max-h-[85vh] max-w-[90vw] rounded-lg object-contain shadow-2xl"
            />
            <div className="mt-2 text-center text-xs text-slate-300">
              {enlarged.attachment.name} · {formatAttachmentSize(enlarged.attachment.size)}
            </div>
            <button
              type="button"
              aria-label="Закрыть"
              title="Закрыть (Esc)"
              onClick={() => setEnlarged(null)}
              className="absolute -right-3 -top-3 flex h-7 w-7 items-center justify-center rounded-full border border-slate-600 bg-[#2b2d30] text-slate-200 shadow-lg transition hover:bg-slate-700"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
