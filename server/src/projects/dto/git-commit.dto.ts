import { IsArray, IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

export class GitCommitDto {
  @IsString()
  @MaxLength(20000)
  message: string;

  @IsArray()
  @IsString({ each: true })
  files: string[];

  @IsOptional()
  @IsBoolean()
  amend?: boolean;

  @IsOptional()
  @IsBoolean()
  push?: boolean;
}
