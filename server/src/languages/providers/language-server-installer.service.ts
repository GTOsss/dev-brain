import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { spawn } from 'child_process';
import { existsSync, promises as fs } from 'fs';
import * as path from 'path';
import { LanguagePackLoader } from '../registry/language-pack.loader';

export interface KnownLanguageServer {
  id: string;
  name: string;
  description: string;
  languages: string[];
  npm?: string;
  bundled?: boolean;
  bin?: string;
  docsUrl?: string;
}

const KNOWN_SERVERS: KnownLanguageServer[] = [
  {
    id: 'typescript',
    name: 'TypeScript / JavaScript (vtsls)',
    description: 'Поставляется вместе с сервером Dev Brain, отдельная установка не требуется.',
    languages: ['typescript', 'typescriptreact', 'javascript', 'javascriptreact'],
    bundled: true,
  },
  {
    id: 'yaml-language-server',
    name: 'YAML Language Server',
    description: 'Опциональный LSP-сервер для YAML (установка по кнопке в DATA_DIR/language-servers).',
    languages: ['yaml'],
    npm: 'yaml-language-server',
    bin: 'yaml-language-server',
    docsUrl: 'https://github.com/redhat-developer/yaml-language-server',
  },
  {
    id: 'bash-language-server',
    name: 'Bash Language Server',
    description: 'Опциональный LSP-сервер для shell-скриптов.',
    languages: ['shellscript'],
    npm: 'bash-language-server',
    bin: 'bash-language-server',
    docsUrl: 'https://github.com/bash-lsp/bash-language-server',
  },
];

export interface LanguageServerInstallStatus extends KnownLanguageServer {
  installed: boolean;
  installedPath: string | null;
  installing: boolean;
}

/**
 * Опциональная установка известных внешних LSP-серверов по явному действию
 * пользователя в DATA_DIR/language-servers/<id>. Без согласия ничего не ставится.
 */
@Injectable()
export class LanguageServerInstallerService {
  private readonly logger = new Logger(LanguageServerInstallerService.name);
  private readonly installing = new Set<string>();

  constructor(private readonly loader: LanguagePackLoader) {}

  private serverDir(id: string) {
    return path.join(this.loader.getDataDir(), 'language-servers', id);
  }

  async list(): Promise<LanguageServerInstallStatus[]> {
    const result: LanguageServerInstallStatus[] = [];
    for (const server of KNOWN_SERVERS) {
      if (server.bundled) {
        let installed = false;
        try {
          require.resolve('@vtsls/language-server/bin/vtsls.js');
          installed = true;
        } catch {
          installed = false;
        }
        result.push({
          ...server,
          installed,
          installedPath: installed ? '@vtsls/language-server' : null,
          installing: false,
        });
        continue;
      }
      const dir = this.serverDir(server.id);
      const binName = server.bin ?? server.id;
      const candidates = [
        path.join(dir, 'node_modules', '.bin', binName),
        path.join(dir, 'node_modules', '.bin', `${binName}.cmd`),
        path.join(dir, 'node_modules', '.bin', `${binName}.ps1`),
        path.join(dir, 'node_modules', '.bin', `${binName}.js`),
      ];
      const installedPath = candidates.find((candidate) => existsSync(candidate)) ?? null;
      result.push({
        ...server,
        installed: Boolean(installedPath),
        installedPath,
        installing: this.installing.has(server.id),
      });
    }
    return result;
  }

  async install(serverId: string): Promise<LanguageServerInstallStatus> {
    const server = KNOWN_SERVERS.find((item) => item.id === serverId);
    if (!server) throw new BadRequestException('Неизвестный языковой сервер');
    if (server.bundled) throw new BadRequestException('Этот сервер уже встроен в Dev Brain');
    if (!server.npm) throw new BadRequestException('Для сервера не задан npm-пакет');
    if (this.installing.has(serverId)) {
      throw new BadRequestException('Установка уже выполняется');
    }
    const dir = this.serverDir(serverId);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, 'package.json'),
      `${JSON.stringify({ name: `dev-brain-server-${serverId}`, private: true, version: '1.0.0' }, null, 2)}\n`,
      'utf8',
    );
    this.installing.add(serverId);
    try {
      const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          process.platform === 'win32' ? process.env.ComSpec || 'cmd.exe' : npmCommand,
          process.platform === 'win32'
            ? ['/d', '/s', '/c', `npm install --no-audit --no-fund --prefix "${dir}" "${server.npm}"`]
            : ['install', '--no-audit', '--no-fund', '--prefix', dir, server.npm as string],
          {
            cwd: dir,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
            env: { ...process.env, npm_config_yes: 'true' },
          },
        );
        let stderr = '';
        child.stdout?.on('error', () => undefined);
        child.stderr?.on('error', () => undefined);
        child.stderr?.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8');
        });
        child.on('error', reject);
        child.on('exit', (code) => {
          if (code === 0) resolve();
          else reject(new Error(stderr.trim() || `npm install завершился с кодом ${code}`));
        });
      });
      this.logger.log(`Установлен языковой сервер ${serverId} в ${dir}`);
    } catch (error) {
      throw new BadRequestException(
        `Не удалось установить ${server.name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.installing.delete(serverId);
    }
    const list = await this.list();
    const result = list.find((item) => item.id === serverId);
    if (!result) throw new BadRequestException('Сервер не найден после установки');
    return result;
  }
}
