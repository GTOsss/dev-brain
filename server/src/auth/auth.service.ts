import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Repository } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import { User, UserRole } from '../entities/user.entity';
import { LoginDto } from './dto/login.dto';

@Injectable()
export class AuthService implements OnModuleInit {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async onModuleInit() {
    const count = await this.users.count();
    if (count > 0) return;
    // В desktop-режиме администратор создаётся через онбординг (POST /api/setup/initialize),
    // а не дефолтной парой admin/admin.
    if (String(this.config.get<string>('DEV_BRAIN_DESKTOP') ?? process.env.DEV_BRAIN_DESKTOP ?? '').trim() === '1') {
      console.log('[auth] Первичный администратор не создан: требуется онбординг');
      return;
    }

    const username = this.config.get<string>('ADMIN_USERNAME', 'admin');
    const password = this.config.get<string>('ADMIN_PASSWORD', 'admin');
    const admin = this.users.create({
      username,
      passwordHash: await bcrypt.hash(password, 10),
      displayName: 'Администратор',
      role: UserRole.ADMIN,
    });
    await this.users.save(admin);
    console.log(`[auth] Создан администратор по умолчанию: ${username}`);
  }

  async login(dto: LoginDto) {
    const user = await this.users
      .createQueryBuilder('user')
      .addSelect('user.passwordHash')
      .where('user.username = :username', { username: dto.username })
      .getOne();

    if (!user || !(await bcrypt.compare(dto.password, user.passwordHash))) {
      return null;
    }

    const token = await this.jwt.signAsync({
      sub: user.id,
      username: user.username,
      role: user.role,
    });

    return {
      token,
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        role: user.role,
        harnessEnabled: user.harnessEnabled,
        harnessPresetId: user.harnessPresetId,
      },
    };
  }

  async me(userId: string) {
    return this.users.findOne({ where: { id: userId } });
  }
}
