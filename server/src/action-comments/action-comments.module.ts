import { Module } from '@nestjs/common';
import { HarnessModule } from '../harness/harness.module';
import { OpencodeModule } from '../opencode/opencode.module';
import { ActionCommentsService } from './action-comments.service';

@Module({
  imports: [HarnessModule, OpencodeModule],
  providers: [ActionCommentsService],
  exports: [ActionCommentsService],
})
export class ActionCommentsModule {}
