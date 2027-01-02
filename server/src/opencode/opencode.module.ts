import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { HarnessModule } from '../harness/harness.module';
import { OpencodeService } from './opencode.service';
import { OpencodeAuthService } from './opencode-auth.service';
import { OpencodeAuthController } from './opencode-auth.controller';
import { HarnessRunnerService } from './harness-runner.service';

@Module({
  imports: [HarnessModule, AuthModule],
  controllers: [OpencodeAuthController],
  providers: [OpencodeService, OpencodeAuthService, HarnessRunnerService],
  exports: [OpencodeService, HarnessRunnerService],
})
export class OpencodeModule {}
