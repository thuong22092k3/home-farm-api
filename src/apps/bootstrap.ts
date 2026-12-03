import { Module, type Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppController } from '../app.controller.js';
import { AppService } from '../app.service.js';
import { PlatformModule } from '../platform/platform.module.js';
import { PlatformStore } from '../platform/platform-store.service.js';
import { startRabbitWorker } from '../platform/events/rabbit-worker.js';
import type { ConsumerRole } from '../platform/events/consumers.js';

export async function bootstrapService(
  module: Type<unknown>,
  role?: ConsumerRole,
  core = false,
) {
  @Module({
    imports: core ? [module] : [PlatformModule, module],
    controllers: core ? [] : [AppController],
    providers: core ? [] : [AppService],
  })
  class ServiceModule {}

  const app = await NestFactory.create(ServiceModule);
  app.setGlobalPrefix('api/v1');
  app.enableCors();
  const stop =
    role && process.env.HOMEFARM_SPLIT_MODE === 'true'
      ? startRabbitWorker(role, app.get(PlatformStore))
      : undefined;
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    void (async () => {
      try {
        await stop?.();
      } finally {
        await app.close();
      }
    })().catch(() => {
      process.exitCode = 1;
    });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  await app.listen(process.env.PORT ?? 3000, '0.0.0.0');
}
