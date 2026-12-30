import { Allow, IsBoolean, IsIn, IsOptional, IsString } from 'class-validator';

export class CreateTaskDto {
  @IsOptional()
  @IsString()
  title?: string;

  /** Нормализуется провайдером (1–10, дефолт 5) — принимаем любое значение. */
  @IsOptional()
  @Allow()
  priority?: unknown;

  /** Массив путей внутри `.spec/` или строка; нормализуется провайдером. */
  @IsOptional()
  @Allow()
  spec?: unknown;

  @IsOptional()
  @IsIn(['todo', 'done'])
  status?: 'todo' | 'done';

  /** Выполнять задачу в отдельной git-ветке через worktree. */
  @IsBoolean()
  @IsOptional()
  worktree?: boolean;
}
