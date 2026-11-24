import { Module } from '@nestjs/common';
import { AdminPortalController } from './admin-portal.controller.js';
import { SuperAdminController } from './super-admin.controller.js';

@Module({ controllers: [AdminPortalController, SuperAdminController] })
export class AdminModule {}
