import { IsArray, IsBoolean, IsObject, IsOptional, IsString } from 'class-validator';
import type { ProjectSettings } from '@dev-brain/language-core';

export class ProjectSettingsDto
  implements Pick<ProjectSettings, 'files' | 'languages' | 'json' | 'markdown' | 'typescript'>
{
  @IsOptional()
  @IsObject()
  files?: ProjectSettings['files'];

  @IsOptional()
  @IsObject()
  languages?: ProjectSettings['languages'];

  @IsOptional()
  @IsObject()
  json?: ProjectSettings['json'];

  @IsOptional()
  @IsObject()
  markdown?: ProjectSettings['markdown'];

  @IsOptional()
  @IsObject()
  typescript?: ProjectSettings['typescript'];
}

export class InstallPackDto {
  @IsOptional()
  @IsString()
  path?: string;

  @IsOptional()
  @IsString()
  zipBase64?: string;

  @IsOptional()
  @IsString()
  filename?: string;
}

export class PositionDto {
  @IsString()
  uri: string;

  @IsObject()
  position: { line: number; character: number };

  @IsOptional()
  @IsBoolean()
  includeDeclaration?: boolean;
}

export class UriDto {
  @IsString()
  uri: string;
}

export class SymbolQueryDto {
  @IsOptional()
  @IsString()
  query?: string;
}

export class InstallServerDto {
  @IsOptional()
  @IsBoolean()
  confirm?: boolean;
}

export class PackActionDto {
  @IsOptional()
  @IsString()
  packId?: string;
}

export class FileMatchDto {
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  fileMatch?: string[];
}
