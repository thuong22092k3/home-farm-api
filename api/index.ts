import type { Request, Response } from 'express';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module.js';

type RequestHandler = (request: Request, response: Response) => unknown;

let serverPromise: Promise<RequestHandler> | undefined;

async function createServer(): Promise<RequestHandler> {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api/v1');
  app.enableCors({
    origin: process.env.CORS_ORIGINS?.split(',').map((origin) => origin.trim()) ??
      true,
    credentials: true,
  });
  await app.init();
  return app.getHttpAdapter().getInstance() as RequestHandler;
}

export default async function handler(request: Request, response: Response) {
  serverPromise ??= createServer();
  const server = await serverPromise;
  return server(request, response);
}
