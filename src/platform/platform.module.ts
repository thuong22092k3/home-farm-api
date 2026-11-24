import { Global, Module } from '@nestjs/common';
import { PlatformStore } from './platform-store.service.js';
import { PortalAuthGuard } from './auth/portal-auth.guard.js';
import { RolesGuard } from './auth/roles.guard.js';
import { PermissionsGuard } from './auth/permissions.guard.js';

@Global()
@Module({
  providers: [PlatformStore, PortalAuthGuard, RolesGuard, PermissionsGuard],
  exports: [PlatformStore, PortalAuthGuard, RolesGuard, PermissionsGuard],
})
export class PlatformModule {}
