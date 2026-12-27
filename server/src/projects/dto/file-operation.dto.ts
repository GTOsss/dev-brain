import { IsBoolean, IsIn, IsOptional, IsString } from 'class-validator';

export class FileOperationDto {
  @IsIn(['create', 'rename', 'delete'])
  operation: 'create' | 'rename' | 'delete';

  @IsString()
  path: string;

  @IsOptional()
  @IsString()
  newPath?: string;

  @IsOptional()
  @IsString()
  content?: string;

  @IsOptional()
  @IsBoolean()
  overwrite?: boolean;
}
