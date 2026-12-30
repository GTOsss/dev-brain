import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { LanguagesModule } from '../languages/languages.module';
import { ProjectsModule } from '../projects/projects.module';
import { LocalTaskProvider } from './local-task.provider';
import { TasksController } from './tasks.controller';
import { TasksService } from './tasks.service';

@Module({
  imports: [ProjectsModule, AuthModule, LanguagesModule],
  controllers: [TasksController],
  providers: [TasksService, LocalTaskProvider],
  exports: [TasksService],
})
export class TasksModule {}
