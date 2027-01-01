import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { WorktreeConflictFileSaveInput } from '../worktrees/worktree.types';
import type { Response } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtUser } from '../auth/jwt-user';
import { SessionsService } from './sessions.service';
import { SessionsGateway } from './sessions.gateway';
import { CreateSessionDto } from './dto/create-session.dto';
import { UpdateSessionDto } from './dto/update-session.dto';
import { EnableWorktreeDto } from './dto/enable-worktree.dto';
import { CancelWorktreeDto } from './dto/cancel-worktree.dto';
import { SaveConflictFileDto } from './dto/save-conflict-file.dto';
import { UploadAttachmentDto } from './dto/upload-attachment.dto';
import { SessionAttachmentsService } from './session-attachments.service';
import {
  buildContentDisposition,
  resolveResponseContentType,
} from './session-attachment.rules';
import { ActionCommentsService } from '../action-comments/action-comments.service';
import { HarnessPresetsService } from '../harness/harness-presets.service';
import type { OpencodeActionComment } from '../opencode/opencode.types';

interface ActionCommentResponse {
  sessionId: string;
  messageId: string;
  actionId: string;
  comment: OpencodeActionComment;
}

@Controller('sessions')
@UseGuards(AuthGuard)
export class SessionsController {
  private readonly commentRequests = new Map<string, Promise<ActionCommentResponse>>();

  constructor(
    private readonly sessions: SessionsService,
    private readonly actionComments: ActionCommentsService,
    private readonly harnessPresets: HarnessPresetsService,
    private readonly gateway: SessionsGateway,
    private readonly attachments: SessionAttachmentsService,
  ) {}

  @Get()
  async findAll(@CurrentUser() user: JwtUser, @Query('projectId') projectId?: string) {
    const sessions = await this.sessions.findAll(user.id, projectId);
    const changed = await this.sessions.reconcileWorktrees(sessions);
    for (const session of changed) {
      this.gateway.notifySessionWorktree(
        user.id,
        session.id,
        session.worktree,
        session.worktreeDisabled === true,
      );
    }
    return sessions;
  }

  @Post()
  create(@CurrentUser() user: JwtUser, @Body() dto: CreateSessionDto) {
    return this.sessions.create(user.id, dto);
  }

  @Patch(':id')
  async update(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSessionDto,
  ) {
    const updated = await this.sessions.update(user.id, id, dto);
    if (dto.unread !== undefined) {
      this.gateway.notifySessionUnread(user.id, id, updated.unread);
    }
    return updated;
  }

  @Delete(':id')
  remove(@CurrentUser() user: JwtUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sessions.remove(user.id, id);
  }

  @Get(':id/messages')
  getMessages(@CurrentUser() user: JwtUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.sessions.getMessages(user.id, id);
  }

  @Post(':id/attachments')
  async uploadAttachment(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UploadAttachmentDto,
  ) {
    await this.sessions.findOwned(user.id, id);
    return this.attachments.saveAttachment(id, {
      name: dto.name,
      mime: dto.mime,
      dataBase64: dto.dataBase64,
    });
  }

  @Get(':id/attachments')
  async listAttachments(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.sessions.findOwned(user.id, id);
    return this.attachments.listAttachments(id);
  }

  @Get(':id/attachments/:attachmentId')
  async getAttachment(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('attachmentId') attachmentId: string,
    @Res() response: Response,
  ) {
    await this.sessions.findOwned(user.id, id);
    const { meta, buffer } = await this.attachments.getAttachment(id, attachmentId);
    const contentType = resolveResponseContentType(meta);
    response.setHeader('Content-Type', contentType);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Disposition', buildContentDisposition(meta.name, meta.kind));
    response.setHeader('Content-Length', String(buffer.length));
    response.setHeader('Cache-Control', 'private, max-age=3600');
    response.status(200).end(buffer);
  }

  @Delete(':id/attachments/:attachmentId')
  @HttpCode(200)
  async deleteAttachment(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('attachmentId') attachmentId: string,
  ) {
    await this.sessions.findOwned(user.id, id);
    await this.attachments.deleteAttachment(id, attachmentId);
    return { ok: true };
  }

  @Post(':id/worktree')
  @HttpCode(200)
  async enableWorktree(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto?: EnableWorktreeDto,
  ) {
    const result = await this.sessions.enableWorktree(user.id, id, {
      taskId: dto?.taskId ?? null,
    });
    this.gateway.notifySessionWorktree(
      user.id,
      id,
      result.session.worktree,
      result.session.worktreeDisabled === true,
    );
    return result;
  }

  @Delete(':id/worktree')
  @HttpCode(200)
  async cancelWorktree(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto?: CancelWorktreeDto,
  ) {
    const result = await this.sessions.cancelWorktree(user.id, id, {
      disableAuto: dto?.disableAuto,
    });
    this.gateway.notifySessionWorktree(
      user.id,
      id,
      result.session.worktree,
      result.session.worktreeDisabled === true,
    );
    return result;
  }

  @Post(':id/worktree/merge')
  @HttpCode(200)
  async mergeWorktree(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const result = await this.sessions.mergeWorktree(user.id, id);
    this.gateway.notifySessionWorktree(user.id, id, result.session.worktree);
    return result;
  }

  @Get(':id/worktree/merge-status')
  async mergeStatus(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.sessions.mergeStatus(user.id, id);
  }

  @Get(':id/worktree/merge-preview')
  async mergePreview(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.sessions.worktreeMergePreview(user.id, id);
  }

  @Get(':id/worktree/merge-preview/file')
  async mergePreviewFile(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('path') filePath?: string,
  ) {
    return this.sessions.worktreeMergePreviewFile(user.id, id, filePath ?? '');
  }

  @Get(':id/worktree/diff')
  async worktreeDiff(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.sessions.worktreeDiff(user.id, id);
  }

  @Get(':id/worktree/diff/file')
  async worktreeDiffFile(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('path') filePath?: string,
  ) {
    return this.sessions.worktreeDiffFile(user.id, id, filePath ?? '');
  }

  @Get(':id/worktree/diff/file/contents')
  async worktreeDiffContents(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('path') filePath?: string,
  ) {
    return this.sessions.worktreeDiffContents(user.id, id, filePath ?? '');
  }

  @Get(':id/worktree/conflict')
  async getWorktreeConflict(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res() response: Response,
  ) {
    const conflict = await this.sessions.getWorktreeConflict(user.id, id);
    response.status(200).json(conflict ?? null);
  }

  @Get(':id/worktree/conflict/file')
  async getWorktreeConflictFile(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('path') filePath?: string,
  ) {
    return this.sessions.getWorktreeConflictFile(user.id, id, filePath ?? '');
  }

  @Put(':id/worktree/conflict/file')
  async saveWorktreeConflictFile(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveConflictFileDto,
  ) {
    const saved = await this.sessions.saveWorktreeConflictFile(user.id, id, dto);
    return saved;
  }

  @Put(':id/worktree/conflict/files')
  async saveWorktreeConflictFiles(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const files = Array.isArray(body)
      ? body
      : body && typeof body === 'object' && Array.isArray((body as { files?: unknown }).files)
        ? (body as { files: unknown[] }).files
        : null;
    if (!files) {
      throw new BadRequestException('Ожидается массив файлов (или { files: [...] })');
    }
    for (const item of files) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new BadRequestException('Элемент списка файлов должен быть объектом');
      }
    }
    return this.sessions.saveWorktreeConflictFiles(
      user.id,
      id,
      files as WorktreeConflictFileSaveInput[],
    );
  }

  @Post(':id/worktree/conflict/complete')
  @HttpCode(200)
  async completeWorktreeConflict(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const result = await this.sessions.completeWorktreeConflict(user.id, id);
    this.gateway.notifySessionWorktree(user.id, id, result.session.worktree);
    return result;
  }

  @Delete(':id/worktree/conflict')
  @HttpCode(200)
  async cancelWorktreeConflict(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.sessions.cancelWorktreeConflict(user.id, id);
  }

  @Post(':id/messages/:messageId/actions/:actionId/comment')
  async commentAction(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) sessionId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Param('actionId') actionId: string,
  ): Promise<ActionCommentResponse> {
    const key = `${sessionId}:${messageId}:${actionId}`;
    const pending = this.commentRequests.get(key);
    if (pending) return pending;

    const request = this.commentActionInternal(user, sessionId, messageId, actionId).finally(
      () => {
        this.commentRequests.delete(key);
      },
    );
    this.commentRequests.set(key, request);
    return request;
  }

  private async commentActionInternal(
    user: JwtUser,
    sessionId: string,
    messageId: string,
    actionId: string,
  ): Promise<ActionCommentResponse> {
    const session = await this.sessions.findOwned(user.id, sessionId);
    const message = await this.sessions.findOwnedMessage(user.id, sessionId, messageId);
    const action = (message.actions ?? []).find((item) => item.id === actionId);
    if (!action) throw new NotFoundException('Действие не найдено');

    if (action.comment?.text) {
      return { sessionId, messageId, actionId, comment: action.comment };
    }

    const preset = this.harnessPresets.findPreset(session.harnessPresetId) ?? null;
    const defaultModel = await this.harnessPresets.resolveModel(preset);
    try {
      const comment = await this.actionComments.commentAction(action, {
        defaultModel,
        onDelta: (delta) => {
          this.gateway.broadcastActionCommentDelta(sessionId, {
            messageId,
            actionId,
            delta,
          });
        },
      });
      const saved = await this.sessions.setActionComment(
        user.id,
        sessionId,
        messageId,
        actionId,
        comment,
      );
      const response: ActionCommentResponse = {
        sessionId,
        messageId,
        actionId,
        comment: saved,
      };
      this.gateway.broadcastActionComment(sessionId, {
        messageId,
        actionId,
        comment: saved,
      });
      return response;
    } catch (error) {
      this.gateway.broadcastActionCommentError(sessionId, {
        messageId,
        actionId,
        message: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }
}
