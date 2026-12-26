import { IsOptional, IsString, IsUUID, MinLength } from 'class-validator';

export class CreateSessionDto {
  @IsUUID()
  projectId: string;

  @IsString()
  @IsOptional()
  @MinLength(1)
  title?: string;
}
