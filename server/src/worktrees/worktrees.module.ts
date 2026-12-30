import { Module } from '@nestjs/common';
import { HarnessModule } from '../harness/harness.module';
import { WorktreesService } from './worktrees.service';

@Module({
  imports: [HarnessModule],
  providers: [WorktreesService],
  exports: [WorktreesService],
})
export class WorktreesModule {}
