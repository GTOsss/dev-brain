import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Project } from '../entities/project.entity';
import { AuthModule } from '../auth/auth.module';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';
import { FolderBrowserService } from './folder-browser.service';
import { ProjectFilesService } from './project-files.service';
import { ProjectGitService } from './project-git.service';
import { ProjectSystemFilesService } from './project-system-files.service';

@Module({
  imports: [TypeOrmModule.forFeature([Project]), AuthModule],
  controllers: [ProjectsController],
  providers: [
    ProjectsService,
    ProjectSystemFilesService,
    FolderBrowserService,
    ProjectFilesService,
    ProjectGitService,
  ],
  exports: [ProjectsService],
})
export class ProjectsModule {}
