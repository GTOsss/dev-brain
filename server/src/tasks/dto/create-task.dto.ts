import { Allow, IsBoolean, IsIn, IsOptional, IsString } from 'class-validator';

export class CreateTaskDto {
  @IsOptional()
  @IsString()
  title?: string;

  /** Тип Conventional Commits; нормализуется провайдером (неизвестный → chore). */
  @IsOptional()
  @IsString()
  type?: string;

  /** Scope Conventional Commits; нормализуется провайдером (пусто → не задан). */
  @IsOptional()
  @IsString()
  scope?: string | null;

  /** Нормализуется провайдером (1–10, дефолт 5) — принимаем любое значение. */
  @IsOptional()
  @Allow()
  priority?: unknown;

  /** Массив путей внутри `.spec/` или строка; нормализуется провайдером. */
  @IsOptional()
  @Allow()
  spec?: unknown;

  @IsOptional()
  @IsIn(['draft', 'ready', 'done'])
  status?: 'draft' | 'ready' | 'done';

  /** Выполнять задачу в отдельной git-ветке через worktree. */
  @IsBoolean()
  @IsOptional()
  worktree?: boolean;

  /** Markdown-тело новой задачи (шаблон описания). */
  @IsOptional()
  @IsString()
  body?: string;
}
