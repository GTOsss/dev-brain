import { IsBoolean, IsOptional, IsString, MinLength } from 'class-validator';

export class UpdateSessionDto {
  @IsString()
  @IsOptional()
  @MinLength(1)
  title?: string;

  @IsBoolean()
  @IsOptional()
  harnessEnabled?: boolean;

  @IsBoolean()
  @IsOptional()
  safeMode?: boolean;

  @IsBoolean()
  @IsOptional()
  roMode?: boolean;

  @IsString()
  @IsOptional()
  harnessPresetId?: string | null;

  @IsBoolean()
  @IsOptional()
  unread?: boolean;
}
