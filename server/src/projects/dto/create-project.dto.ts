import { IsIn, IsOptional, IsString, MinLength } from 'class-validator';

export class CreateProjectDto {
  /** Путь к директории проекта на машине, где запущен сервер. */
  @IsString()
  @MinLength(1)
  path: string;

  @IsString()
  @IsOptional()
  name?: string;

  /** Что делать с уже существующими системными файлами проекта. */
  @IsOptional()
  @IsIn(['create-missing', 'overwrite'])
  systemFilesMode?: 'create-missing' | 'overwrite';
}
