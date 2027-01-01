import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class EnableWorktreeDto {
  /** Id задачи из `.task-manager/<id>.md`: создаёт worktree с метаданными задачи. */
  @IsString()
  @IsOptional()
  @MinLength(1)
  @MaxLength(200)
  taskId?: string;
}
