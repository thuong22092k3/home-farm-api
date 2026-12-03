import { AdminLogisticsController } from './admin-logistics.controller.js';
import { FarmerLogisticsController } from './farmer-logistics.controller.js';
import { Module } from '@nestjs/common';
import { LogisticsController } from './logistics.controller.js';

@Module({
  controllers: [
    LogisticsController,
    FarmerLogisticsController,
    AdminLogisticsController,
  ],
})
export class LogisticsModule {}
