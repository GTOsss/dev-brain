import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';
import { startWebServer } from './static-web';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService);

  app.setGlobalPrefix('api');
  app.enableCors({ origin: true, credentials: true });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));

  const apiPort = Number(config.get<string>('API_PORT', '3001'));
  const webPort = Number(config.get<string>('WEB_PORT', '5173'));

  await app.listen(apiPort);
  console.log(`[api] NestJS сервер запущен: http://localhost:${apiPort}`);

  if (config.get<string>('NODE_ENV') === 'production') {
    await startWebServer(webPort, apiPort);
  }
}

bootstrap();
