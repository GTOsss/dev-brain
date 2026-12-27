import { ArrayMinSize, IsArray, IsString } from 'class-validator';

export class GitStageDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  files: string[];
}
