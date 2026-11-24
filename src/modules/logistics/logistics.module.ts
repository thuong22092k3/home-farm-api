import { Module } from '@nestjs/common';
import { LogisticsController } from './logistics.controller.js';

@Module({ controllers: [LogisticsController] })
export class LogisticsModule {}
