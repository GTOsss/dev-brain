import {
  BadRequestException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { HarnessPresetsService } from '../harness/harness-presets.service';
import type { OpencodePromptFile } from '../opencode/opencode.types';
import {
  ATTACHMENT_TTL_MS,
  MAX_ATTACHMENT_BYTES,
  decodeAttachmentBase64,
  isAttachmentUuid,
  validateAttachmentCandidate,
  type SessionAttachment,
  type SessionAttachmentMeta,
  type StoredSessionAttachmentMeta,
} from './session-attachment.rules';

const CONTENT_FILE_NAME = 'content';
const META_FILE_NAME = 'meta.json';
const PURGE_INTERVAL_MS = 60 * 60 * 1000;

function toMeta(meta: StoredSessionAttachmentMeta): SessionAttachmentMeta {
  return {
    id: meta.id,
    name: meta.name,
    mime: meta.mime,
    size: meta.size,
    kind: meta.kind,
  };
}

/**
 * Хранилище вложений AI-сессий вне каталога проекта/worktree:
 * `<DATA_DIR>/session-attachments/<sessionId>/<attachmentId>/`
 * (`content` — байты файла, `meta.json` — оригинальное имя/тип/размер/признак отправки).
 * Путь строится только из проверенных UUID сессии и вложения.
 */
@Injectable()
export class SessionAttachmentsService implements OnModuleInit, OnModuleDestroy {
  private purgeTimer: NodeJS.Timeout | null = null;

  constructor(private readonly harnessPresets: HarnessPresetsService) {}

  onModuleInit(): void {
    this.purgeTimer = setInterval(() => {
      void this.purgeStale().catch(() => undefined);
    }, PURGE_INTERVAL_MS);
    this.purgeTimer.unref?.();
    void this.purgeStale().catch(() => undefined);
  }

  onModuleDestroy(): void {
    if (this.purgeTimer) clearInterval(this.purgeTimer);
    this.purgeTimer = null;
  }

  private rootDir(): string {
    return path.join(this.harnessPresets.getDataDir(), 'session-attachments');
  }

  private sessionDir(sessionId: string): string {
    if (!isAttachmentUuid(sessionId)) {
      throw new NotFoundException('Сессия не найдена');
    }
    return path.join(this.rootDir(), sessionId);
  }

  private attachmentDir(sessionId: string, attachmentId: string): string {
    if (!isAttachmentUuid(attachmentId)) {
      throw new NotFoundException('Вложение не найдено');
    }
    return path.join(this.sessionDir(sessionId), attachmentId);
  }

  private contentPath(sessionId: string, attachmentId: string): string {
    return path.join(this.attachmentDir(sessionId, attachmentId), CONTENT_FILE_NAME);
  }

  private metaPath(sessionId: string, attachmentId: string): string {
    return path.join(this.attachmentDir(sessionId, attachmentId), META_FILE_NAME);
  }

  private async readStoredMeta(
    sessionId: string,
    attachmentId: string,
  ): Promise<StoredSessionAttachmentMeta | null> {
    if (!isAttachmentUuid(sessionId) || !isAttachmentUuid(attachmentId)) return null;
    try {
      const raw = await fs.readFile(this.metaPath(sessionId, attachmentId), 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredSessionAttachmentMeta>;
      if (
        !parsed ||
        parsed.id !== attachmentId ||
        parsed.sessionId !== sessionId ||
        typeof parsed.name !== 'string' ||
        typeof parsed.mime !== 'string' ||
        typeof parsed.size !== 'number' ||
        parsed.size <= 0 ||
        parsed.size > MAX_ATTACHMENT_BYTES ||
        (parsed.kind !== 'image' &&
          parsed.kind !== 'pdf' &&
          parsed.kind !== 'text' &&
          parsed.kind !== 'file')
      ) {
        return null;
      }
      return {
        id: parsed.id,
        sessionId: parsed.sessionId,
        name: parsed.name,
        mime: parsed.mime,
        size: parsed.size,
        kind: parsed.kind,
        createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : 0,
        sent: parsed.sent === true,
      };
    } catch {
      return null;
    }
  }

  private async writeStoredMeta(meta: StoredSessionAttachmentMeta): Promise<void> {
    const dir = this.attachmentDir(meta.sessionId, meta.id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, META_FILE_NAME),
      JSON.stringify(meta, null, 2),
      'utf8',
    );
  }

  /** Сохраняет загруженный файл; метаданные и содержимое — в каталоге UUID вложения. */
  async saveAttachment(
    sessionId: string,
    input: { name: string; mime?: string; dataBase64: string },
  ): Promise<SessionAttachment> {
    this.sessionDir(sessionId);
    const buffer = decodeAttachmentBase64(input.dataBase64);
    const validation = validateAttachmentCandidate({
      name: input.name,
      mime: input.mime ?? '',
      size: buffer.length,
    });
    if (!validation.ok) {
      throw new BadRequestException(validation.error);
    }
    const id = randomUUID();
    const stored: StoredSessionAttachmentMeta = {
      id,
      sessionId,
      name: validation.name,
      mime: validation.mime,
      size: buffer.length,
      kind: validation.kind,
      createdAt: Date.now(),
      sent: false,
    };
    const dir = this.attachmentDir(sessionId, id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, CONTENT_FILE_NAME), buffer);
    await this.writeStoredMeta(stored);
    void this.purgeStale().catch(() => undefined);
    return {
      id: stored.id,
      sessionId: stored.sessionId,
      name: stored.name,
      mime: stored.mime,
      size: stored.size,
      kind: stored.kind,
    };
  }

  /** Вложения, реально существующие на диске для этой сессии. */
  async listAttachments(sessionId: string): Promise<SessionAttachmentMeta[]> {
    let entries: string[];
    try {
      entries = await fs.readdir(this.sessionDir(sessionId));
    } catch {
      return [];
    }
    const result: SessionAttachmentMeta[] = [];
    for (const entry of entries) {
      if (!isAttachmentUuid(entry)) continue;
      const meta = await this.readStoredMeta(sessionId, entry);
      if (!meta) continue;
      try {
        await fs.access(this.contentPath(sessionId, entry));
      } catch {
        continue;
      }
      result.push(toMeta(meta));
    }
    return result;
  }

  async getAttachment(
    sessionId: string,
    attachmentId: string,
  ): Promise<{ meta: SessionAttachmentMeta; buffer: Buffer }> {
    const meta = await this.readStoredMeta(sessionId, attachmentId);
    if (!meta) throw new NotFoundException('Вложение не найдено');
    let buffer: Buffer;
    try {
      buffer = await fs.readFile(this.contentPath(sessionId, attachmentId));
    } catch {
      throw new NotFoundException('Вложение не найдено');
    }
    return { meta: toMeta(meta), buffer };
  }

  async deleteAttachment(sessionId: string, attachmentId: string): Promise<void> {
    if (!isAttachmentUuid(sessionId) || !isAttachmentUuid(attachmentId)) {
      throw new NotFoundException('Вложение не найдено');
    }
    await fs
      .rm(this.attachmentDir(sessionId, attachmentId), { recursive: true, force: true })
      .catch(() => undefined);
  }

  /** Удаляет все вложения сессии (при удалении чата). */
  async removeSessionAttachments(sessionId: string): Promise<void> {
    if (!isAttachmentUuid(sessionId)) return;
    await fs
      .rm(path.join(this.rootDir(), sessionId), { recursive: true, force: true })
      .catch(() => undefined);
  }

  /**
   * Проверяет вложения для `session:send`: только id этой сессии, метаданные и
   * файл существуют, размер в лимите. Готовит `files` для OpenCode с абсолютными `file:` URL.
   */
  async resolveForSend(
    sessionId: string,
    attachmentIds: string[],
  ): Promise<{ metas: SessionAttachmentMeta[]; files: OpencodePromptFile[] }> {
    const metas: SessionAttachmentMeta[] = [];
    const files: OpencodePromptFile[] = [];
    for (const attachmentId of attachmentIds) {
      if (!isAttachmentUuid(attachmentId)) {
        throw new BadRequestException('Некорректный идентификатор вложения');
      }
      const meta = await this.readStoredMeta(sessionId, attachmentId);
      if (!meta) {
        throw new BadRequestException(
          `Вложение не найдено или принадлежит другой сессии: ${attachmentId}`,
        );
      }
      const contentPath = this.contentPath(sessionId, attachmentId);
      let stat: Awaited<ReturnType<typeof fs.stat>>;
      try {
        stat = await fs.stat(contentPath);
      } catch {
        throw new BadRequestException(`Файл вложения не найден: ${meta.name}`);
      }
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_ATTACHMENT_BYTES) {
        throw new BadRequestException(`Файл вложения недоступен: ${meta.name}`);
      }
      const publicMeta = toMeta(meta);
      metas.push(publicMeta);
      files.push({
        uri: pathToFileURL(path.resolve(contentPath)).href,
        name: meta.name,
      });
    }
    return { metas, files };
  }

  /** Помечает вложения отправленными — они больше не попадают под TTL-очистку. */
  async markSent(sessionId: string, attachmentIds: string[]): Promise<void> {
    for (const attachmentId of attachmentIds) {
      const meta = await this.readStoredMeta(sessionId, attachmentId);
      if (!meta || meta.sent) continue;
      try {
        await this.writeStoredMeta({ ...meta, sent: true });
      } catch {
        // Best-effort: TTL-очистка не должна мешать отправке.
      }
    }
  }

  /** Удаляет неотправленные (осиротевшие) вложения старше TTL. */
  async purgeStale(now: number = Date.now()): Promise<number> {
    let removed = 0;
    let sessionEntries: string[];
    try {
      sessionEntries = await fs.readdir(this.rootDir());
    } catch {
      return 0;
    }
    for (const sessionEntry of sessionEntries) {
      if (!isAttachmentUuid(sessionEntry)) continue;
      const sessionPath = path.join(this.rootDir(), sessionEntry);
      let attachmentEntries: string[];
      try {
        attachmentEntries = await fs.readdir(sessionPath);
      } catch {
        continue;
      }
      for (const attachmentEntry of attachmentEntries) {
        if (!isAttachmentUuid(attachmentEntry)) continue;
        const meta = await this.readStoredMeta(sessionEntry, attachmentEntry);
        let stale: boolean;
        if (!meta) {
          // Метаданные могли ещё не записаться (идёт загрузка) — удаляем только древние каталоги.
          try {
            const dirStat = await fs.stat(path.join(sessionPath, attachmentEntry));
            stale = now - dirStat.mtimeMs > ATTACHMENT_TTL_MS;
          } catch {
            stale = false;
          }
        } else {
          stale = !meta.sent && now - (meta.createdAt || 0) > ATTACHMENT_TTL_MS;
        }
        if (!stale) continue;
        await fs
          .rm(path.join(sessionPath, attachmentEntry), { recursive: true, force: true })
          .then(() => {
            removed += 1;
          })
          .catch(() => undefined);
      }
    }
    return removed;
  }
}
