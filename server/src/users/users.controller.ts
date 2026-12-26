import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtUser } from '../auth/jwt-user';
import { UserRole } from '../entities/user.entity';
import { UsersService } from './users.service';
import { CreateUserDto } from './dto/create-user.dto';

@Controller('users')
@UseGuards(AuthGuard)
export class UsersController {
  constructor(private readonly users: UsersService) {}

  private assertAdmin(user: JwtUser) {
    if (user.role !== UserRole.ADMIN) throw new ForbiddenException('Только для администратора');
  }

  @Get()
  findAll(@CurrentUser() user: JwtUser) {
    this.assertAdmin(user);
    return this.users.findAll();
  }

  @Post()
  create(@CurrentUser() user: JwtUser, @Body() dto: CreateUserDto) {
    this.assertAdmin(user);
    return this.users.create(dto);
  }

  @Delete(':id')
  remove(@CurrentUser() user: JwtUser, @Param('id', ParseUUIDPipe) id: string) {
    this.assertAdmin(user);
    if (user.id === id) throw new ForbiddenException('Нельзя удалить самого себя');
    return this.users.remove(id);
  }
}
