import { Controller, Get, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { HarnessPresetsService } from './harness-presets.service';

@Controller('harness')
@UseGuards(AuthGuard)
export class HarnessController {
  constructor(private readonly presets: HarnessPresetsService) {}

  @Get('presets')
  getPresets() {
    return this.presets.getPresets();
  }
}
