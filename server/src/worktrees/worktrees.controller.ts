import { Body, Controller, Get, HttpCode, Post, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtUser } from '../auth/jwt-user';
import { SessionsGateway } from '../sessions/sessions.gateway';
import { SessionsService } from '../sessions/sessions.service';
import { MergeAllWorktreesDto } from './dto/merge-all-worktrees.dto';
import { MergeWorktreeDto } from './dto/merge-worktree.dto';

/**
 * REST-точка входа для harness-агента (CLI `dev-brain worktree merge` /
 * `merge-all`): находит сессию по sessionId/ветке/текущему каталогу и вызывает
 * тот же серверный merge, что и кнопка «Вмержить» в UI.
 */
@Controller('worktrees')
@UseGuards(AuthGuard)
export class WorktreesController {
  constructor(
    private readonly sessions: SessionsService,
    private readonly gateway: SessionsGateway,
  ) {}

  @Get('pending')
  async pending(@CurrentUser() user: JwtUser, @Query('projectId') projectId?: string) {
    return this.sessions.pendingWorktreeMerges(user.id, projectId);
  }

  @Post('merge')
  @HttpCode(200)
  async merge(@CurrentUser() user: JwtUser, @Body() dto: MergeWorktreeDto) {
    const result = await this.sessions.mergeWorktreeByLocation(user.id, dto);
    this.gateway.notifySessionWorktree(user.id, result.session.id, result.session.worktree);
    return result;
  }

  @Post('merge-all')
  @HttpCode(200)
  async mergeAll(@CurrentUser() user: JwtUser, @Body() dto: MergeAllWorktreesDto) {
    return this.sessions.mergeAllWorktrees(user.id, dto);
  }
}
