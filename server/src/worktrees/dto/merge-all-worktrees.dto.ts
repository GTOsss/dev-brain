import { IsArray, IsBoolean, IsOptional, IsString } from 'class-validator';

/** Тело `POST /api/worktrees/merge-all`: пакетный мерж активных worktree-сессий проекта. */
export class MergeAllWorktreesDto {
  @IsOptional()
  @IsString()
  projectId?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  sessionIds?: string[];

  @IsOptional()
  @IsBoolean()
  all?: boolean;

  @IsOptional()
  @IsString()
  cwd?: string;

  @IsOptional()
  @IsBoolean()
  failFast?: boolean;

  @IsOptional()
  @IsString()
  batchId?: string;

  @IsOptional()
  @IsBoolean()
  resume?: boolean;
}
