import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { PlatformPostgres } from './platform-postgres.service.js';
import { PlatformPersistenceInterceptor } from './platform-persistence.interceptor.js';
import { PlatformStore } from './platform-store.service.js';
import { PortalAuthGuard } from './auth/portal-auth.guard.js';
import { RolesGuard } from './auth/roles.guard.js';
import { PermissionsGuard } from './auth/permissions.guard.js';

@Global()
@Module({
  providers: [
    PlatformPostgres,
    { provide: APP_INTERCEPTOR, useClass: PlatformPersistenceInterceptor },
    PlatformStore,
    PortalAuthGuard,
    RolesGuard,
    PermissionsGuard,
  ],
  exports: [
    PlatformPostgres,
    PlatformStore,
    PortalAuthGuard,
    RolesGuard,
    PermissionsGuard,
  ],
})
export class PlatformModule {}
