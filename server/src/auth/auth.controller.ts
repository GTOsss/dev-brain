import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { AuthGuard } from './auth.guard';
import { CurrentUser } from './current-user.decorator';
import { JwtUser } from './jwt-user';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto) {
    const result = await this.auth.login(dto);
    if (!result) {
      throw new UnauthorizedException('Неверный логин или пароль');
    }
    return result;
  }

  @Get('me')
  @UseGuards(AuthGuard)
  async me(@CurrentUser() user: JwtUser) {
    return this.auth.me(user.id);
  }
}
