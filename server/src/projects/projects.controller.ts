import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtUser } from '../auth/jwt-user';
import { ProjectsService } from './projects.service';
import { FolderPickerService } from './folder-picker.service';
import { CreateProjectDto } from './dto/create-project.dto';

@Controller('projects')
@UseGuards(AuthGuard)
export class ProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly folderPicker: FolderPickerService,
  ) {}

  @Get()
  findAll(@CurrentUser() user: JwtUser) {
    return this.projects.findAll(user.id);
  }

  @Post()
  open(@CurrentUser() user: JwtUser, @Body() dto: CreateProjectDto) {
    return this.projects.open(user.id, dto);
  }

  @Post('pick-folder')
  @HttpCode(200)
  async pickFolder() {
    const path = await this.folderPicker.pickFolder();
    return { path };
  }

  @Delete(':id')
  remove(@CurrentUser() user: JwtUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.projects.remove(user.id, id);
  }
}
