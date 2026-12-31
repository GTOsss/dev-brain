import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { Session } from '../entities/session.entity';
import { SessionRun } from '../entities/session-run.entity';
import { LanguagesModule } from '../languages/languages.module';
import { ProjectsModule } from '../projects/projects.module';
import { LocalTaskProvider } from './local-task.provider';
import { TasksController } from './tasks.controller';
import { TasksService } from './tasks.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Session, SessionRun]),
    ProjectsModule,
    AuthModule,
    LanguagesModule,
  ],
  controllers: [TasksController],
  providers: [TasksService, LocalTaskProvider],
  exports: [TasksService],
})
export class TasksModule {}
