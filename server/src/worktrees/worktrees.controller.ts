import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtUser } from '../auth/jwt-user';
import { SessionsGateway } from '../sessions/sessions.gateway';
import { SessionsService } from '../sessions/sessions.service';
import { MergeWorktreeDto } from './dto/merge-worktree.dto';

/**
 * REST-точка входа для harness-агента (CLI `dev-brain worktree merge`):
 * находит сессию по sessionId/ветке/текущему каталогу и вызывает тот же
 * серверный merge, что и кнопка «Вмержить» в UI.
 */
@Controller('worktrees')
@UseGuards(AuthGuard)
export class WorktreesController {
  constructor(
    private readonly sessions: SessionsService,
    private readonly gateway: SessionsGateway,
  ) {}

  @Post('merge')
  @HttpCode(200)
  async merge(@CurrentUser() user: JwtUser, @Body() dto: MergeWorktreeDto) {
    const result = await this.sessions.mergeWorktreeByLocation(user.id, dto);
    this.gateway.notifySessionWorktree(user.id, result.session.id, result.session.worktree);
    return result;
  }
}
