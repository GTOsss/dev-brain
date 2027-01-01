import { useEffect, useState } from 'react';
import { fetchSessionAttachmentBlob } from './attachmentsApi';

interface AttachmentObjectUrlState {
  url: string | null;
  loading: boolean;
  error: boolean;
}

/**
 * Получает object URL вложения через authenticated GET (токен в заголовке).
 * URL освобождается при размонтировании/смене вложения.
 */
export function useAttachmentObjectUrl(
  sessionId: string | null | undefined,
  attachmentId: string | null | undefined,
  enabled = true,
): AttachmentObjectUrlState {
  const [state, setState] = useState<AttachmentObjectUrlState>({
    url: null,
    loading: false,
    error: false,
  });

  useEffect(() => {
    setState({ url: null, loading: false, error: false });
    if (!enabled || !sessionId || !attachmentId) return;

    let cancelled = false;
    let objectUrl: string | null = null;
    setState({ url: null, loading: true, error: false });

    fetchSessionAttachmentBlob(sessionId, attachmentId)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ url: objectUrl, loading: false, error: false });
      })
      .catch(() => {
        if (cancelled) return;
        setState({ url: null, loading: false, error: true });
      });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [sessionId, attachmentId, enabled]);

  return state;
}
