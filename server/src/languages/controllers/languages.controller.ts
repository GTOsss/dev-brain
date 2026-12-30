import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthGuard } from '../../auth/auth.guard';
import { CurrentUser } from '../../auth/current-user.decorator';
import { JwtUser } from '../../auth/jwt-user';
import { ProjectsService } from '../../projects/projects.service';
import { LanguageRegistryService } from '../registry/language-registry.service';
import { LanguagePackLoader } from '../registry/language-pack.loader';
import { ProjectSettingsService } from '../registry/project-settings.service';
import { LanguagePackManagerService } from '../registry/language-pack-manager.service';
import { LanguageTicketService } from '../gateway/language-ticket.service';
import { LanguageIntelligenceService } from '../intelligence/language-intelligence.service';
import { ProviderStatusService } from '../providers/provider-status.service';
import { LanguageServerInstallerService } from '../providers/language-server-installer.service';
import {
  InstallPackDto,
  InstallServerDto,
  PositionDto,
  ProjectSettingsDto,
  SymbolQueryDto,
  UriDto,
} from '../dto/language-requests.dto';

@Controller()
@UseGuards(AuthGuard)
export class LanguagesController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly registry: LanguageRegistryService,
    private readonly loader: LanguagePackLoader,
    private readonly settings: ProjectSettingsService,
    private readonly packManager: LanguagePackManagerService,
    private readonly tickets: LanguageTicketService,
    private readonly intelligence: LanguageIntelligenceService,
    private readonly statuses: ProviderStatusService,
    private readonly serverInstaller: LanguageServerInstallerService,
  ) {}

  private async ownedProject(userId: string, projectId: string) {
    return this.projects.findOne(userId, projectId);
  }

  @Get('languages')
  async listLanguages(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Query('projectId') projectId?: string,
  ) {
    let projectPath: string | null = null;
    let id: string | null = null;
    if (projectId) {
      const project = await this.ownedProject((request as any).user?.id ?? '', projectId);
      projectPath = project.path;
      id = project.id;
    }
    const snapshot = await this.registry.getSnapshot(projectPath, id);
    response.setHeader('ETag', snapshot.etag);
    response.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
    if (request.headers['if-none-match'] === snapshot.etag) {
      response.status(304);
      return null;
    }
    return snapshot;
  }

  @Get('language-packs/:packId/assets/*assetPath')
  async getPackAssetWildcard(
    @Param('packId') packId: string,
    @Param('assetPath') assetPath: string | string[],
    @Req() request: Request,
    @Res() response: Response,
  ) {
    return this.sendAsset(packId, Array.isArray(assetPath) ? assetPath.join('/') : assetPath, request, response);
  }

  @Get('language-packs/:packId/asset')
  async getPackAssetQuery(
    @Param('packId') packId: string,
    @Query('path') assetPath: string,
    @Req() request: Request,
    @Res() response: Response,
  ) {
    return this.sendAsset(packId, assetPath ?? '', request, response);
  }

  private async sendAsset(packId: string, assetPath: string, request: Request, response: Response) {
    const asset = await this.loader.readAsset(packId, assetPath);
    if (!asset) {
      response.status(404).json({ message: 'Ассет языкового пака не найден' });
      return;
    }
    response.setHeader('Content-Type', asset.contentType);
    response.setHeader('ETag', asset.etag);
    response.setHeader('Cache-Control', 'private, max-age=300, must-revalidate');
    if (request.headers['if-none-match'] === asset.etag) {
      response.status(304).end();
      return;
    }
    response.status(200).send(asset.buffer);
  }

  @Post('language-packs/reload')
  @HttpCode(200)
  async reloadPacks() {
    const snapshot = await this.registry.reload();
    return { ok: true, version: snapshot.version, packs: snapshot.packs.length };
  }

  @Post('language-packs/install')
  @HttpCode(200)
  async installPack(@Body() dto: InstallPackDto) {
    let result;
    if (dto.zipBase64) {
      let buffer: Buffer;
      try {
        buffer = Buffer.from(dto.zipBase64, 'base64');
      } catch {
        throw new BadRequestException('Некорректные данные zip-архива');
      }
      result = await this.packManager.installFromZip(buffer, dto.filename);
    } else if (dto.path) {
      result = await this.packManager.installFromDirectory(dto.path);
    } else {
      throw new BadRequestException('Укажите path к директории пака или zipBase64');
    }
    return { ok: true, ...result, version: this.registry.getVersion() };
  }

  @Delete('language-packs/:packId')
  async removePack(@Param('packId') packId: string) {
    return this.packManager.remove(packId);
  }

  @Get('language-servers')
  async listServers() {
    return { servers: await this.serverInstaller.list() };
  }

  @Post('language-servers/:serverId/install')
  @HttpCode(200)
  async installServer(@Param('serverId') serverId: string, @Body() _dto: InstallServerDto) {
    return { ok: true, server: await this.serverInstaller.install(serverId) };
  }

  @Post('projects/:projectId/language-session')
  @HttpCode(200)
  async issueLanguageSession(
    @CurrentUser() user: JwtUser,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ) {
    await this.ownedProject(user.id, projectId);
    return this.tickets.issue(user, projectId);
  }

  private affectsLanguageSettings(dto: ProjectSettingsDto) {
    return (
      dto.files !== undefined ||
      dto.languages !== undefined ||
      dto.json !== undefined ||
      dto.markdown !== undefined ||
      dto.typescript !== undefined
    );
  }

  @Get('projects/:projectId/settings')
  async getProjectSettings(
    @CurrentUser() user: JwtUser,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ) {
    const project = await this.ownedProject(user.id, projectId);
    const raw = await this.settings.readRaw(project.path);
    const effective = await this.settings.getEffective(project.path);
    return { raw, effective };
  }

  @Put('projects/:projectId/settings')
  async updateProjectSettings(
    @CurrentUser() user: JwtUser,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: ProjectSettingsDto,
  ) {
    const project = await this.ownedProject(user.id, projectId);
    const effective = await this.settings.write(project.path, dto as any);
    if (this.affectsLanguageSettings(dto)) {
      this.registry.bumpVersion();
    }
    return { ok: true, raw: await this.settings.readRaw(project.path), effective };
  }

  @Get('projects/:projectId/language-settings')
  async getLanguageSettings(
    @CurrentUser() user: JwtUser,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ) {
    const project = await this.ownedProject(user.id, projectId);
    const raw = await this.settings.readRaw(project.path);
    const effective = await this.settings.getEffective(project.path);
    return { raw, effective };
  }

  @Put('projects/:projectId/language-settings')
  async updateLanguageSettings(
    @CurrentUser() user: JwtUser,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: ProjectSettingsDto,
  ) {
    const project = await this.ownedProject(user.id, projectId);
    const effective = await this.settings.write(project.path, dto as any);
    this.registry.bumpVersion();
    return { ok: true, raw: await this.settings.readRaw(project.path), effective };
  }

  @Get('projects/:projectId/language-status')
  async languageStatus(
    @CurrentUser() user: JwtUser,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ) {
    await this.ownedProject(user.id, projectId);
    return { statuses: this.statuses.listForProject(projectId) };
  }

  @Get('projects/:projectId/intelligence/diagnostics')
  async getDiagnostics(
    @CurrentUser() user: JwtUser,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Query('uri') uri?: string,
  ) {
    const project = await this.ownedProject(user.id, projectId);
    const diagnostics = await this.intelligence.getDiagnostics(project.id, project.path, uri);
    return { projectId: project.id, diagnostics };
  }

  @Post('projects/:projectId/intelligence/outline')
  @HttpCode(200)
  async getOutline(
    @CurrentUser() user: JwtUser,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: UriDto,
  ) {
    const project = await this.ownedProject(user.id, projectId);
    return this.intelligence.getOutline(project.id, project.path, dto.uri);
  }

  @Post('projects/:projectId/intelligence/symbols')
  @HttpCode(200)
  async findSymbols(
    @CurrentUser() user: JwtUser,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: SymbolQueryDto,
  ) {
    const project = await this.ownedProject(user.id, projectId);
    return this.intelligence.findSymbols(project.id, project.path, dto.query ?? '');
  }

  @Post('projects/:projectId/intelligence/hover')
  @HttpCode(200)
  async getHover(
    @CurrentUser() user: JwtUser,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: PositionDto,
  ) {
    const project = await this.ownedProject(user.id, projectId);
    return this.intelligence.getHover(project.id, project.path, dto.uri, dto.position);
  }

  @Post('projects/:projectId/intelligence/references')
  @HttpCode(200)
  async findReferences(
    @CurrentUser() user: JwtUser,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: PositionDto,
  ) {
    const project = await this.ownedProject(user.id, projectId);
    return this.intelligence.findReferences(
      project.id,
      project.path,
      dto.uri,
      dto.position,
      dto.includeDeclaration !== false,
    );
  }

  @Post('projects/:projectId/intelligence/definition')
  @HttpCode(200)
  async getDefinition(
    @CurrentUser() user: JwtUser,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: PositionDto,
  ) {
    const project = await this.ownedProject(user.id, projectId);
    return this.intelligence.getDefinition(project.id, project.path, dto.uri, dto.position);
  }
}
