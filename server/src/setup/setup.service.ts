import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { spawnSync } from 'child_process';
import * as bcrypt from 'bcryptjs';
import * as fs from 'fs';
import { User, UserRole } from '../entities/user.entity';
import { OpencodeService } from '../opencode/opencode.service';
import { resolveDbSettings } from '../database/db-config';

export interface DependencyCheck {
  id: 'git' | 'opencode';
  name: string;
  available: boolean;
  required: boolean;
  binary: string;
  version: string | null;
  message: string;
  installHint: string;
}

export interface SystemDependencies {
  desktop: boolean;
  platform: NodeJS.Platform;
  dockerRequired: boolean;
  database: { driver: string; path: string };
  dataDir: string;
  dependencies: DependencyCheck[];
}

@Injectable()
export class SetupService {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly config: ConfigService,
    private readonly opencode: OpencodeService,
  ) {}

  isDesktopMode(): boolean {
    return String(this.config.get<string>('DEV_BRAIN_DESKTOP') ?? process.env.DEV_BRAIN_DESKTOP ?? '')
      .trim() === '1';
  }

  async needsSetup(): Promise<boolean> {
    return (await this.users.count()) === 0;
  }

  private checkGit(): DependencyCheck {
    const binary = 'git';
    let version: string | null = null;
    try {
      const result = spawnSync(binary, ['--version'], {
        encoding: 'utf8',
        timeout: 2500,
        windowsHide: true,
      });
      if (result.status === 0 && result.stdout) {
        version = result.stdout.trim().split(/\r?\n/)[0] || null;
      }
    } catch {
      version = null;
    }
    const available = Boolean(version);
    return {
      id: 'git',
      name: 'Git',
      available,
      required: true,
      binary,
      version,
      message: available
        ? `Git найден: ${version}`
        : 'Git не найден в PATH. Он нужен для работы с репозиториями, history и worktree-сессиями.',
      installHint:
        'Установите Git for Windows (https://git-scm.com/download/win) и перезапустите Dev Brain. При установке включите добавление git в PATH.',
    };
  }

  private checkOpencode(): DependencyCheck {
    const configured = String(
      this.config.get<string>('OPENCODE_BIN') || process.env.OPENCODE_BIN || 'opencode',
    ).trim();
    const binary = this.opencode.resolveBinary();
    let version: string | null = null;
    const exists = binary && fs.existsSync(binary);
    if (exists) {
      try {
        const result = spawnSync(binary, ['--version'], {
          encoding: 'utf8',
          timeout: 3000,
          windowsHide: true,
        });
        if (result.status === 0 && result.stdout) {
          version = result.stdout.trim().split(/\r?\n/)[0] || null;
        } else {
          version = 'установлен';
        }
      } catch {
        version = 'установлен';
      }
    }
    const available = Boolean(exists || version);
    return {
      id: 'opencode',
      name: 'OpenCode CLI',
      available,
      required: false,
      binary: binary || configured,
      version,
      message: available
        ? `OpenCode CLI найден${version && version !== 'установлен' ? `: ${version}` : ''}`
        : `OpenCode CLI (${configured}) не найден. AI-сессии будут недоступны до установки.`,
      installHint:
        'Установите OpenCode CLI (например, `npm install -g opencode-ai`) или укажите путь к исполняемому файлу в переменной OPENCODE_BIN, затем перезапустите Dev Brain.',
    };
  }

  async getDependencies(): Promise<SystemDependencies> {
    const settings = resolveDbSettings({
      ...process.env,
      ...(this.config.get<string>('DB_DRIVER') ? { DB_DRIVER: this.config.get<string>('DB_DRIVER') } : {}),
      ...(this.config.get<string>('DB_PATH') ? { DB_PATH: this.config.get<string>('DB_PATH') } : {}),
      ...(this.config.get<string>('DATA_DIR') ? { DATA_DIR: this.config.get<string>('DATA_DIR') } : {}),
      ...(this.config.get<string>('DEV_BRAIN_HOME')
        ? { DEV_BRAIN_HOME: this.config.get<string>('DEV_BRAIN_HOME') }
        : {}),
    });
    return {
      desktop: this.isDesktopMode(),
      platform: process.platform,
      dockerRequired: false,
      database: {
        driver: settings.driver,
        path: settings.driver === 'sqlite' ? settings.sqlitePath : 'postgres',
      },
      dataDir: settings.dataDir,
      dependencies: [this.checkGit(), this.checkOpencode()],
    };
  }

  async initialize(input: { username?: string; password?: string; displayName?: string }) {
    if (!(await this.needsSetup())) {
      throw new BadRequestException('Первичная настройка уже выполнена');
    }
    const username = String(input?.username ?? '').trim();
    const password = String(input?.password ?? '');
    if (!/^[A-Za-z0-9_.-]{2,64}$/.test(username)) {
      throw new BadRequestException(
        'Логин должен содержать 2–64 символа (латиница, цифры, ., _, -)',
      );
    }
    if (password.length < 6) {
      throw new BadRequestException('Пароль должен быть не короче 6 символов');
    }
    const admin = this.users.create({
      username,
      passwordHash: await bcrypt.hash(password, 10),
      displayName: String(input?.displayName ?? '').trim() || 'Администратор',
      role: UserRole.ADMIN,
    });
    await this.users.save(admin);
    console.log(`[setup] Создан администратор первичной настройки: ${username}`);
    return { ok: true, username };
  }
}
