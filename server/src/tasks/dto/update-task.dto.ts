import { Allow, IsBoolean, IsIn, IsOptional, IsString } from 'class-validator';

export class UpdateTaskDto {
  @IsIn(['todo', 'done'])
  @IsOptional()
  status?: 'todo' | 'done';

  /** Флаг «выполнять в отдельной git-ветке (worktree)». */
  @IsBoolean()
  @IsOptional()
  worktree?: boolean;

  /** Задел для будущих операций переименования/правки метаданных; локально не используются. */
  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @Allow()
  priority?: unknown;

  @IsOptional()
  @Allow()
  spec?: unknown;
}
