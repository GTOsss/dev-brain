import { IsBoolean, IsIn, IsOptional, IsString } from 'class-validator';

export class SaveConflictFileDto {
  @IsString()
  path!: string;

  @IsString()
  @IsOptional()
  content?: string;

  @IsBoolean()
  @IsOptional()
  deleted?: boolean;

  @IsBoolean()
  @IsOptional()
  resolved?: boolean;

  @IsString()
  @IsIn(['ours', 'theirs', 'delete'])
  @IsOptional()
  choice?: 'ours' | 'theirs' | 'delete';

  @IsString()
  @IsIn(['ours', 'theirs', 'delete'])
  @IsOptional()
  side?: 'ours' | 'theirs' | 'delete';

  @IsString()
  @IsIn(['ours', 'theirs', 'delete'])
  @IsOptional()
  take?: 'ours' | 'theirs' | 'delete';
}
