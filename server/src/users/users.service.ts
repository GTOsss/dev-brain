import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import { User } from '../entities/user.entity';
import { CreateUserDto } from './dto/create-user.dto';

@Injectable()
export class UsersService {
  constructor(@InjectRepository(User) private readonly users: Repository<User>) {}

  findAll() {
    return this.users.find({ order: { createdAt: 'ASC' } });
  }

  async create(dto: CreateUserDto) {
    const exists = await this.users.findOne({ where: { username: dto.username } });
    if (exists) throw new BadRequestException('Пользователь с таким логином уже существует');

    const user = this.users.create({
      username: dto.username,
      displayName: dto.displayName ?? null,
      role: dto.role,
      passwordHash: await bcrypt.hash(dto.password, 10),
    });

    return this.users.save(user);
  }

  async remove(id: string) {
    const user = await this.users.findOne({ where: { id } });
    if (!user) throw new NotFoundException('Пользователь не найден');
    await this.users.remove(user);
    return { ok: true };
  }
}
