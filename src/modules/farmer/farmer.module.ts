import { Module } from '@nestjs/common';
import { FarmerPortalController } from './farmer-portal.controller.js';

@Module({ controllers: [FarmerPortalController] })
export class FarmerModule {}
