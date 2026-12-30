import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { existsSync, statSync } from 'fs';
import * as path from 'path';
import { Project } from '../entities/project.entity';
import { CreateProjectDto } from './dto/create-project.dto';
import { ProjectSystemFilesService } from './project-system-files.service';

@Injectable()
export class ProjectsService {
  constructor(
    @InjectRepository(Project) private readonly projects: Repository<Project>,
    private readonly systemFiles: ProjectSystemFilesService,
  ) {}

  findAll(ownerId: string) {
    return this.projects.find({ where: { ownerId }, order: { updatedAt: 'DESC' } });
  }

  async findOne(ownerId: string, id: string) {
    const project = await this.projects.findOne({ where: { id, ownerId } });
    if (!project) throw new NotFoundException('Проект не найден');
    return project;
  }

  async open(ownerId: string, dto: CreateProjectDto) {
    const raw = dto.path.trim();
    if (!raw) throw new BadRequestException('Укажите путь к проекту');

    const absolute = path.resolve(raw);
    if (!existsSync(absolute)) {
      throw new BadRequestException(`Директория не найдена: ${absolute}`);
    }
    if (!statSync(absolute).isDirectory()) {
      throw new BadRequestException(`Указанный путь не является директорией: ${absolute}`);
    }

    const systemFilesResult = await this.systemFiles.prepare(absolute, dto.systemFilesMode);
    if (systemFilesResult.action === 'confirm') {
      throw new ConflictException({
        code: 'SYSTEM_FILES_EXIST',
        message: 'В папке проекта уже есть системные директории или файлы dev-brain',
        path: absolute,
        existing: systemFilesResult.existing,
        missing: systemFilesResult.missing,
      });
    }

    const existing = await this.projects.findOne({ where: { ownerId, path: absolute } });
    const name = dto.name?.trim() || path.basename(absolute) || absolute;

    if (existing) {
      if (dto.name?.trim() && existing.name !== name) {
        existing.name = name;
        return this.projects.save(existing);
      }
      return existing;
    }

    const project = this.projects.create({ ownerId, path: absolute, name });
    return this.projects.save(project);
  }

  async remove(ownerId: string, id: string) {
    const project = await this.findOne(ownerId, id);
    await this.projects.remove(project);
    return { ok: true };
  }
}
