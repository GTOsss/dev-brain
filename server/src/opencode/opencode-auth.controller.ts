import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { OpencodeAuthService } from './opencode-auth.service';
import { CompleteOpencodeAuthDto } from './dto/complete-opencode-auth.dto';

@Controller('harness/opencode-auth')
@UseGuards(AuthGuard)
export class OpencodeAuthController {
  constructor(private readonly auth: OpencodeAuthService) {}

  @Get('status')
  getStatus() {
    return this.auth.getStatus();
  }

  @Post('start')
  @HttpCode(200)
  start() {
    return this.auth.start();
  }

  @Get('attempts/:attemptID')
  getAttempt(@Param('attemptID') attemptID: string) {
    return this.auth.getAttemptStatus(attemptID);
  }

  @Post('attempts/:attemptID/complete')
  @HttpCode(200)
  complete(
    @Param('attemptID') attemptID: string,
    @Body() dto: CompleteOpencodeAuthDto,
  ) {
    return this.auth.complete(attemptID, dto?.code);
  }

  @Delete('attempts/:attemptID')
  @HttpCode(204)
  async cancel(@Param('attemptID') attemptID: string): Promise<void> {
    await this.auth.cancel(attemptID);
  }

  @Post('attempts/:attemptID/open')
  @HttpCode(200)
  openBrowser(@Param('attemptID') attemptID: string) {
    return this.auth.openBrowser(attemptID);
  }
}
