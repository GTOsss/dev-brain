import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class UploadAttachmentDto {
  /** Оригинальное имя файла (используется только в метаданных, не как путь). */
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name: string;

  @IsString()
  @IsOptional()
  @MaxLength(200)
  mime?: string;

  /** Содержимое файла в base64 (допускается data:-URL). */
  @IsString()
  @MinLength(1)
  dataBase64: string;
}
