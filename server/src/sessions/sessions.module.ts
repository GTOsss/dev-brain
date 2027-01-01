import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Session } from '../entities/session.entity';
import { Message } from '../entities/message.entity';
import { SessionRun } from '../entities/session-run.entity';
import { Project } from '../entities/project.entity';
import { User } from '../entities/user.entity';
import { AuthModule } from '../auth/auth.module';
import { HarnessModule } from '../harness/harness.module';
import { OpencodeModule } from '../opencode/opencode.module';
import { ActionCommentsModule } from '../action-comments/action-comments.module';
import { TasksModule } from '../tasks/tasks.module';
import { LanguagesModule } from '../languages/languages.module';
import { WorktreesModule } from '../worktrees/worktrees.module';
import { WorktreesController } from '../worktrees/worktrees.controller';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';
import { SessionsGateway } from './sessions.gateway';
import { SessionAttachmentsService } from './session-attachments.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Session, Message, SessionRun, Project, User]),
    AuthModule,
    HarnessModule,
    OpencodeModule,
    ActionCommentsModule,
    TasksModule,
    LanguagesModule,
    WorktreesModule,
  ],
  controllers: [SessionsController, WorktreesController],
  providers: [SessionsService, SessionsGateway, SessionAttachmentsService],
  exports: [SessionsService, TypeOrmModule],
})
export class SessionsModule {}
