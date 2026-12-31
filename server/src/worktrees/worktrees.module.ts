import { Module } from '@nestjs/common';
import { HarnessModule } from '../harness/harness.module';
import { WorktreeMergeJobsService } from './worktree-merge-jobs.service';
import { WorktreesService } from './worktrees.service';

@Module({
  imports: [HarnessModule],
  providers: [WorktreesService, WorktreeMergeJobsService],
  exports: [WorktreesService, WorktreeMergeJobsService],
})
export class WorktreesModule {}
