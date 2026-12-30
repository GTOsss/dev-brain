import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtUser } from '../auth/jwt-user';
import { CreateTaskDto } from './dto/create-task.dto';
import { UpdateTaskDto } from './dto/update-task.dto';
import { TasksService } from './tasks.service';

@Controller('projects')
@UseGuards(AuthGuard)
export class TasksController {
  constructor(private readonly tasks: TasksService) {}

  @Get(':id/tasks')
  list(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.tasks.list(user.id, id);
  }

  @Post(':id/tasks')
  create(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateTaskDto,
  ) {
    return this.tasks.create(user.id, id, dto);
  }

  @Patch(':id/tasks/:taskId')
  update(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('taskId') taskId: string,
    @Body() dto: UpdateTaskDto,
  ) {
    return this.tasks.update(user.id, id, taskId, {
      ...(dto.status !== undefined ? { status: dto.status } : {}),
      ...(dto.worktree !== undefined ? { worktree: dto.worktree } : {}),
      ...(dto.type !== undefined ? { type: dto.type } : {}),
      ...(dto.scope !== undefined ? { scope: dto.scope } : {}),
    });
  }

  @Delete(':id/tasks/:taskId')
  remove(
    @CurrentUser() user: JwtUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('taskId') taskId: string,
  ) {
    return this.tasks.remove(user.id, id, taskId);
  }
}
