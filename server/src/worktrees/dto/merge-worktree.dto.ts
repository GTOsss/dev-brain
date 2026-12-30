import { IsOptional, IsString } from 'class-validator';

/** Выбор worktree-сессии для мержа через CLI: по id, ветке или каталогу. */
export class MergeWorktreeDto {
  @IsOptional()
  @IsString()
  sessionId?: string;

  @IsOptional()
  @IsString()
  branch?: string;

  @IsOptional()
  @IsString()
  cwd?: string;
}
