import { SetMetadata } from '@nestjs/common';
import type { AdminPermission } from '../domain.js';

export const PERMISSIONS_KEY = 'permissions';
export const RequirePermissions = (...permissions: AdminPermission[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);
