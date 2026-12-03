import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { defer, lastValueFrom } from 'rxjs';
import { PlatformStore } from './platform-store.service.js';

const MANUAL_TRANSACTION = 'platform:manual-transaction';
export const ManualPlatformTransaction = () =>
  SetMetadata(MANUAL_TRANSACTION, true);

@Injectable()
export class PlatformPersistenceInterceptor implements NestInterceptor {
  constructor(
    private readonly store: PlatformStore,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    const url = context.switchToHttp().getRequest<{ path: string }>().path;
    if (
      this.reflector.get<boolean>(MANUAL_TRANSACTION, context.getHandler()) ||
      /\/health\/(live|ready)\/?$/.test(url)
    )
      return next.handle();
    return defer(() =>
      this.store.run(() => lastValueFrom<unknown>(next.handle())),
    );
  }
}
