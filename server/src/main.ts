import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { json, urlencoded } from 'express';
import { AppModule } from './app.module';
import { startWebServer } from './static-web';
import { LanguagesGateway } from './languages/gateway/languages.gateway';
import type { Server } from 'http';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  const config = app.get(ConfigService);

  // Увеличенный лимит тела нужен для установки zip-паков (base64 в JSON).
  app.use(json({ limit: '100mb' }));
  app.use(urlencoded({ extended: true, limit: '100mb' }));
  app.setGlobalPrefix('api');
  app.enableCors({ origin: true, credentials: true });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));

  const apiPort = Number(config.get<string>('API_PORT', '3001'));
  const webPort = Number(config.get<string>('WEB_PORT', '5173'));

  const server = (await app.listen(apiPort)) as unknown as Server;
  console.log(`[api] NestJS сервер запущен: http://localhost:${apiPort}`);

  try {
    app.get(LanguagesGateway).attach(server);
  } catch (error) {
    console.error('[api] Не удалось подключить языковой WebSocket-шлюз:', error);
  }

  const staticWebEnabled = !['0', 'false', 'off'].includes(
    (config.get<string>('DEV_BRAIN_STATIC_WEB') ?? '1').trim().toLowerCase(),
  );
  if (config.get<string>('NODE_ENV') === 'production' && staticWebEnabled) {
    await startWebServer(webPort, apiPort);
  }
}

bootstrap();
