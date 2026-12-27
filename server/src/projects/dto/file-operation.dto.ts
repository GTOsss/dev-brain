import { IsBoolean, IsIn, IsOptional, IsString } from 'class-validator';

export class FileOperationDto {
  @IsIn(['create', 'create-directory', 'rename', 'delete'])
  operation: 'create' | 'create-directory' | 'rename' | 'delete';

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
