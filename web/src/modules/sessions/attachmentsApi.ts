import { api, getToken } from '@/shared/api/client';
import { apiUrl } from '@/shared/api/config';
import type { SessionAttachment, SessionAttachmentMeta } from '@/shared/types';

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    let part = '';
    for (let index = 0; index < chunk.length; index += 1) {
      part += String.fromCharCode(chunk[index]);
    }
    binary += part;
  }
  return btoa(binary);
}

/** Загружает файл вложения в сессию (JSON с base64; лимит проверяется на сервере). */
export async function uploadSessionAttachment(
  sessionId: string,
  file: File,
  mime: string,
): Promise<SessionAttachment> {
  const dataBase64 = arrayBufferToBase64(await file.arrayBuffer());
  return api<SessionAttachment>(
    `/sessions/${encodeURIComponent(sessionId)}/attachments`,
    {
      method: 'POST',
      body: JSON.stringify({ name: file.name, mime, dataBase64 }),
    },
  );
}

/** Список вложений, реально существующих на сервере (для восстановления черновика). */
export async function listSessionAttachments(
  sessionId: string,
): Promise<SessionAttachmentMeta[]> {
  const result = await api<unknown>(
    `/sessions/${encodeURIComponent(sessionId)}/attachments`,
  );
  if (!Array.isArray(result)) return [];
  return result.filter(
    (item): item is SessionAttachmentMeta =>
      Boolean(item) &&
      typeof item === 'object' &&
      typeof (item as SessionAttachmentMeta).id === 'string' &&
      typeof (item as SessionAttachmentMeta).name === 'string',
  );
}

/** Удаляет неотправленное вложение (best-effort). */
export async function deleteSessionAttachment(
  sessionId: string,
  attachmentId: string,
): Promise<void> {
  try {
    await api(
      `/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(attachmentId)}`,
      { method: 'DELETE' },
    );
  } catch {
    // Удаление неотправленного вложения не должно мешать работе композера.
  }
}

/** Загружает содержимое вложения с JWT в заголовке (токен не попадает в URL). */
export async function fetchSessionAttachmentBlob(
  sessionId: string,
  attachmentId: string,
): Promise<Blob> {
  const token = getToken();
  const response = await fetch(
    apiUrl(
      `/api/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(attachmentId)}`,
    ),
    {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    },
  );
  if (!response.ok) {
    throw new Error(`Не удалось загрузить вложение (${response.status})`);
  }
  return response.blob();
}

/** Скачивает вложение через authenticated-запрос и запускает сохранение файла. */
export async function downloadSessionAttachment(
  sessionId: string,
  attachmentId: string,
  name: string,
): Promise<void> {
  const blob = await fetchSessionAttachmentBlob(sessionId, attachmentId);
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name || 'file';
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
