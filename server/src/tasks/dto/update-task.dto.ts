import { Allow, IsBoolean, IsIn, IsOptional, IsString } from 'class-validator';

export class UpdateTaskDto {
  @IsIn(['draft', 'ready', 'in-progress', 'done'])
  @IsOptional()
  status?: 'draft' | 'ready' | 'in-progress' | 'done';

  /** Флаг «выполнять в отдельной git-ветке (worktree)». */
  @IsBoolean()
  @IsOptional()
  worktree?: boolean;

  /** Тип Conventional Commits (нормализуется провайдером). */
  @IsOptional()
  @IsString()
  type?: string;

  /** Scope Conventional Commits (пустая строка очищает поле). */
  @IsOptional()
  @IsString()
  scope?: string;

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
