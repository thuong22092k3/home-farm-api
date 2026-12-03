import { NestFactory } from '@nestjs/core';
import { AppModule, ObserveInstrument } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    instrument: ObserveInstrument,
  });
  app.setGlobalPrefix('api/v1');
  app.enableCors();
  await app.listen(
    process.env.PORT ?? 3000,
    process.env.PLATFORM_BIND_HOST ?? '0.0.0.0',
  );
}
await bootstrap();
