import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import Database from 'better-sqlite3';
import { AppController } from './app.controller';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { ProjectsModule } from './projects/projects.module';
import { SessionsModule } from './sessions/sessions.module';
import { OpencodeModule } from './opencode/opencode.module';
import { HarnessModule } from './harness/harness.module';
import { LanguagesModule } from './languages/languages.module';
import { TasksModule } from './tasks/tasks.module';
import { SetupModule } from './setup/setup.module';
import { runPendingMigrations } from './database/migrate';
import { resolveDbSettings } from './database/db-config';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['../.env', '.env'],
    }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: async (config: ConfigService): Promise<any> => {
        const pick = (key: string, fallback: string) => {
          const fromConfig = config.get<string>(key);
          if (fromConfig !== undefined && fromConfig !== null && String(fromConfig).trim() !== '') {
            return String(fromConfig).trim();
          }
          const fromEnv = process.env[key];
          if (fromEnv !== undefined && fromEnv !== null && String(fromEnv).trim() !== '') {
            return String(fromEnv).trim();
          }
          return fallback;
        };
        const dbEnv: Record<string, string> = {
          DB_DRIVER: pick('DB_DRIVER', 'sqlite').toLowerCase(),
          DB_PATH: pick('DB_PATH', ''),
          DATA_DIR: pick('DATA_DIR', ''),
          DEV_BRAIN_HOME: pick('DEV_BRAIN_HOME', ''),
          DB_HOST: pick('DB_HOST', 'localhost'),
          DB_PORT: pick('DB_PORT', '5433'),
          DB_USER: pick('DB_USER', 'dev_brain'),
          DB_PASSWORD: pick('DB_PASSWORD', 'dev_brain'),
          DB_NAME: pick('DB_NAME', 'dev_brain'),
        };
        // Схема БД обновляется только контролируемыми миграциями (server/src/database),
        // а не TypeORM synchronize. Миграции идемпотентны: если runtime-супервизор уже
        // выполнил их перед стартом релиза, здесь они просто проверят версию.
        await runPendingMigrations({ env: dbEnv });
        const settings = resolveDbSettings(dbEnv);
        if (settings.driver === 'postgres') {
          return {
            type: 'postgres' as const,
            host: settings.postgres.host,
            port: settings.postgres.port,
            username: settings.postgres.user,
            password: settings.postgres.password,
            database: settings.postgres.database,
            autoLoadEntities: true,
            synchronize: false,
            retryAttempts: 15,
            retryDelay: 2000,
          };
        }
        return {
          type: 'better-sqlite3' as const,
          database: settings.sqlitePath,
          driver: Database,
          autoLoadEntities: true,
          synchronize: false,
          enableWAL: true,
          prepareDatabase: (db: { pragma: (sql: string) => unknown }) => {
            db.pragma('foreign_keys = ON');
            db.pragma('busy_timeout = 5000');
          },
        };
      },
    }),
    AuthModule,
    UsersModule,
    ProjectsModule,
    SessionsModule,
    OpencodeModule,
    HarnessModule,
    LanguagesModule,
    TasksModule,
    SetupModule,
  ],
  controllers: [AppController],
})
export class AppModule {}
