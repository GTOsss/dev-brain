import { Module } from '@nestjs/common';
import { HarnessModule } from '../harness/harness.module';
import { OpencodeService } from './opencode.service';
import { HarnessRunnerService } from './harness-runner.service';

@Module({
  imports: [HarnessModule],
  providers: [OpencodeService, HarnessRunnerService],
  exports: [OpencodeService, HarnessRunnerService],
})
export class OpencodeModule {}
