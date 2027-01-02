import { IsString } from 'class-validator';

export class CompleteOpencodeAuthDto {
  @IsString()
  code!: string;
}
