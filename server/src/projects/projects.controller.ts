import {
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
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtUser } from '../auth/jwt-user';
import { ProjectsService } from './projects.service';
import { FolderBrowserService } from './folder-browser.service';
import { ProjectFilesService } from './project-files.service';
import { ProjectGitService } from './project-git.service';
import { CreateProjectDto } from './dto/create-project.dto';
import { GitCommitDto } from './dto/git-commit.dto';
import { GitCommitMessageDto } from './dto/git-commit-message.dto';
import { GitRollbackDto } from './dto/git-rollback.dto';
import { GitStageDto } from './dto/git-stage.dto';
import { SaveFileDto } from './dto/save-file.dto';
import { FileOperationDto } from './dto/file-operation.dto';

@Controller('projects')
@UseGuards(AuthGuard)
export class ProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly folderBrowser: FolderBrowserService,
    private readonly projectFiles: ProjectFilesService,
    private readonly projectGit: ProjectGitService,
  ) {}

  @Get()
  findAll(@CurrentUser() user: JwtUser) {
    return this.projects.findAll(user.id);
  }

  @Post()
  open(@CurrentUser() user: JwtUser, @Body() dto: CreateProjectDto) {
    return this.projects.open(user.id, dto);
  }

  @Get('browse')
  browseFolders(@Query('path') path?: string) {
    return this.folderBrowser.browse(path);
  }

  @Get(':id/files')
  listFiles(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('path') relativePath?: string,
  ) {
    return this.projectFiles.listDirectory(user.id, id, relativePath ?? '');
  }

  @Get(':id/file')
  readFile(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('path') relativePath?: string,
  ) {
    return this.projectFiles.readFile(user.id, id, relativePath ?? '');
  }

  @Get(':id/file-index')
  fileIndex(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.projectFiles.listFileIndex(user.id, id);
  }

  @Get(':id/spec')
  specTree(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.projectFiles.listSpecTree(user.id, id);
  }

  @Put(':id/file')
  saveFile(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveFileDto,
  ) {
    return this.projectFiles.writeFile(user.id, id, dto.path, dto.content, {
      baseMtimeMs: dto.baseMtimeMs,
      force: dto.force,
      create: dto.create,
    });
  }

  @Post(':id/file-operation')
  @HttpCode(200)
  fileOperation(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: FileOperationDto,
  ) {
    return this.projectFiles.fileOperation(user.id, id, dto.operation, dto.path, {
      newPath: dto.newPath,
      content: dto.content,
      overwrite: dto.overwrite,
    });
  }

  @Get(':id/git-status')
  gitStatus(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.projectGit.getStatus(user.id, id);
  }

  @Get(':id/git-commit-status')
  gitCommitStatus(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.projectGit.getCommitStatus(user.id, id);
  }

  @Get(':id/git-diff')
  gitDiff(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('path') relativePath?: string,
  ) {
    return this.projectGit.getFileDiff(user.id, id, relativePath ?? '');
  }

  @Get(':id/git-diff-contents')
  gitDiffContents(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('path') relativePath?: string,
  ) {
    return this.projectGit.getFileDiffContents(user.id, id, relativePath ?? '');
  }

  @Get(':id/git-head-content')
  gitHeadContent(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('path') relativePath?: string,
  ) {
    return this.projectGit.getHeadFileContent(user.id, id, relativePath ?? '');
  }

  @Get(':id/git-history')
  gitHistory(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('limit') limit?: string,
    @Query('skip') skip?: string,
  ) {
    const parsedLimit = limit !== undefined ? Number(limit) : undefined;
    const parsedSkip = skip !== undefined ? Number(skip) : undefined;
    return this.projectGit.getHistory(user.id, id, {
      limit:
        parsedLimit !== undefined && Number.isFinite(parsedLimit)
          ? parsedLimit
          : undefined,
      skip:
        parsedSkip !== undefined && Number.isFinite(parsedSkip) ? parsedSkip : undefined,
    });
  }

  @Get(':id/git-commit-files')
  gitCommitFiles(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('hash') hash?: string,
  ) {
    return this.projectGit.getCommitFiles(user.id, id, hash ?? '');
  }

  @Get(':id/git-commit-diff')
  gitCommitDiff(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('hash') hash?: string,
    @Query('path') relativePath?: string,
  ) {
    return this.projectGit.getCommitFileDiff(
      user.id,
      id,
      hash ?? '',
      relativePath ?? '',
    );
  }

  @Get(':id/git-commit-diff-contents')
  gitCommitDiffContents(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('hash') hash?: string,
    @Query('path') relativePath?: string,
  ) {
    return this.projectGit.getCommitFileDiffContents(
      user.id,
      id,
      hash ?? '',
      relativePath ?? '',
    );
  }

  @Post(':id/git-commit')
  @HttpCode(200)
  gitCommit(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: GitCommitDto,
  ) {
    return this.projectGit.commit(user.id, id, dto);
  }

  @Post(':id/git-commit-message')
  @HttpCode(200)
  gitCommitMessage(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: GitCommitMessageDto,
  ) {
    return this.projectGit.generateCommitMessage(user.id, id, dto);
  }

  @Post(':id/git-stage')
  @HttpCode(200)
  gitStage(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: GitStageDto,
  ) {
    return this.projectGit.stage(user.id, id, dto);
  }

  @Post(':id/git-rollback')
  @HttpCode(200)
  gitRollback(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: GitRollbackDto,
  ) {
    return this.projectGit.rollback(user.id, id, dto);
  }

  @Post(':id/git-init')
  @HttpCode(200)
  gitInit(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.projectGit.initRepository(user.id, id);
  }

  @Delete(':id')
  remove(@CurrentUser() user: JwtUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.projects.remove(user.id, id);
  }
}
