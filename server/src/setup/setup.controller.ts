import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { SetupService } from './setup.service';

@Controller()
export class SetupController {
  constructor(private readonly setup: SetupService) {}

  @Get('setup/status')
  async status() {
    return {
      needsSetup: await this.setup.needsSetup(),
      ...(await this.setup.getDependencies()),
    };
  }

  @Get('system/dependencies')
  async dependencies() {
    return this.setup.getDependencies();
  }

  @Post('setup/initialize')
  @HttpCode(201)
  async initialize(@Body() body: { username?: string; password?: string; displayName?: string }) {
    return this.setup.initialize(body ?? {});
  }
}
