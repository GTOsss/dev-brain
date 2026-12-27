import { IsBoolean, IsNumber, IsOptional, IsString } from 'class-validator';

export class SaveFileDto {
  @IsString()
  path: string;

  @IsString()
  content: string;

  @IsOptional()
  @IsNumber()
  baseMtimeMs?: number;

  @IsOptional()
  @IsBoolean()
  force?: boolean;

  @IsOptional()
  @IsBoolean()
  create?: boolean;
}
