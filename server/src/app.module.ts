import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { ProjectsModule } from './projects/projects.module';
import { SessionsModule } from './sessions/sessions.module';
import { OpencodeModule } from './opencode/opencode.module';
import { HarnessModule } from './harness/harness.module';
import { LanguagesModule } from './languages/languages.module';
import { TasksModule } from './tasks/tasks.module';
import { runPendingMigrations } from './database/migrate';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['../.env', '.env'],
    }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: async (config: ConfigService) => {
        const dbConfig = {
          host: config.get<string>('DB_HOST', 'localhost'),
          port: Number(config.get<string>('DB_PORT', '5433')),
          username: config.get<string>('DB_USER', 'dev_brain'),
          password: config.get<string>('DB_PASSWORD', 'dev_brain'),
          database: config.get<string>('DB_NAME', 'dev_brain'),
        };
        // Схема БД обновляется только контролируемыми миграциями (server/src/database),
        // а не TypeORM synchronize. Миграции идемпотентны: если runtime-супервизор уже
        // выполнил их перед стартом релиза, здесь они просто проверят версию.
        await runPendingMigrations({
          env: {
            DB_HOST: dbConfig.host,
            DB_PORT: String(dbConfig.port),
            DB_USER: dbConfig.username,
            DB_PASSWORD: dbConfig.password,
            DB_NAME: dbConfig.database,
          },
        });
        return {
          type: 'postgres',
          ...dbConfig,
          autoLoadEntities: true,
          synchronize: false,
          retryAttempts: 15,
          retryDelay: 2000,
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
  ],
  controllers: [AppController],
})
export class AppModule {}
