import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { HarnessController } from './harness.controller';
import { HarnessPresetsService } from './harness-presets.service';

@Module({
  imports: [AuthModule],
  controllers: [HarnessController],
  providers: [HarnessPresetsService],
  exports: [HarnessPresetsService],
})
export class HarnessModule {}
