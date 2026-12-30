import { Allow, IsIn, IsOptional, IsString } from 'class-validator';

export class UpdateTaskDto {
  @IsIn(['todo', 'done'])
  status: 'todo' | 'done';

  /** Задел под внешние провайдеры/будущие поля; локально игнорируется. */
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
