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

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['../.env', '.env'],
    }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.get<string>('DB_HOST', 'localhost'),
        port: Number(config.get<string>('DB_PORT', '5433')),
        username: config.get<string>('DB_USER', 'dev_brain'),
        password: config.get<string>('DB_PASSWORD', 'dev_brain'),
        database: config.get<string>('DB_NAME', 'dev_brain'),
        autoLoadEntities: true,
        synchronize: true,
        retryAttempts: 15,
        retryDelay: 2000,
      }),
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
