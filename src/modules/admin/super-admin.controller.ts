import { Paginated } from '../../platform/pagination.js';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { hashPassword } from '../../platform/auth/credentials.js';
import { CurrentUser } from '../../platform/auth/current-user.decorator.js';
import { PortalAuthGuard } from '../../platform/auth/portal-auth.guard.js';
import { Roles } from '../../platform/auth/roles.decorator.js';
import { RolesGuard } from '../../platform/auth/roles.guard.js';
import { ADMIN_PERMISSIONS, publicUser } from '../../platform/domain.js';
import type { AdminPermission, Entity } from '../../platform/domain.js';
import { PlatformStore } from '../../platform/platform-store.service.js';

@Controller('super-admin')
@UseGuards(PortalAuthGuard, RolesGuard)
@Roles('SUPER_ADMIN')
export class SuperAdminController {
  constructor(private readonly store: PlatformStore) {}

  @Get('permissions')
  @Paginated('super-admin.permissions')
  permissions() {
    return [...ADMIN_PERMISSIONS, 'ADMINS_MANAGE'];
  }

  @Get('admins')
  @Paginated('super-admin.admins')
  admins() {
    return this.store
      .list('users')
      .filter((user) => ['ADMIN', 'SUPER_ADMIN'].includes(String(user.role)))
      .map(publicUser);
  }

  @Post('admins')
  async createAdmin(
    @Body() body: Record<string, unknown>,
    @CurrentUser() superAdmin: Entity,
  ) {
    this.store.requireFields(body, ['name', 'email', 'password']);
    if (typeof body.password !== 'string' || !body.password.length || body.password.length > 1024)
      throw new BadRequestException('Invalid password');
    const password = await hashPassword(body.password);
    const email = String(body.email).trim().toLowerCase();
    if (this.store.findOne('users', (user) => ['ADMIN', 'SUPER_ADMIN'].includes(String(user.role)) && String(user.email).trim().toLowerCase() === email)) {
      throw new BadRequestException('Email already exists');
    }
    const permissions = this.validatePermissions(body.permissions);
    const admin = this.store.create('users', {
      name: body.name,
      email,
      password,
      phone: body.phone,
      role: 'ADMIN',
      status: 'ACTIVE',
      permissions,
      createdBy: superAdmin.id,
    });
    this.store.audit(superAdmin.id, 'CREATE_ADMIN', 'USER', admin.id, {
      permissions,
    });
    return publicUser(admin);
  }

  @Patch('admins/:id/permissions')
  assignPermissions(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() superAdmin: Entity,
  ) {
    const admin = this.store.get('users', id);
    if (admin.role !== 'ADMIN')
      throw new BadRequestException('Target must be an ADMIN');
    const permissions = this.validatePermissions(body.permissions);
    const updated = this.store.update('users', id, { permissions });
    this.store.audit(superAdmin.id, 'ASSIGN_PERMISSIONS', 'USER', id, {
      permissions,
    });
    return publicUser(updated);
  }

  @Patch('admins/:id/status')
  updateStatus(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() superAdmin: Entity,
  ) {
    this.store.requireFields(body, ['status']);
    const admin = this.store.get('users', id);
    if (admin.role !== 'ADMIN')
      throw new BadRequestException('Target must be an ADMIN');
    const updated = this.store.update('users', id, {
      status: body.status,
    });
    this.store.audit(superAdmin.id, 'CHANGE_ADMIN_STATUS', 'USER', id, {
      status: body.status,
    });
    return publicUser(updated);
  }

  private validatePermissions(value: unknown): AdminPermission[] {
    const requested = Array.isArray(value) ? value : [];
    const allowed = new Set<string>(ADMIN_PERMISSIONS);
    return requested.filter(
      (permission): permission is AdminPermission =>
        typeof permission === 'string' && allowed.has(permission),
    );
  }
}
