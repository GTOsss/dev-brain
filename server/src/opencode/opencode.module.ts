import { Module } from '@nestjs/common';
import { HarnessModule } from '../harness/harness.module';
import { OpencodeService } from './opencode.service';

@Module({
  imports: [HarnessModule],
  providers: [OpencodeService],
  exports: [OpencodeService],
})
export class OpencodeModule {}
