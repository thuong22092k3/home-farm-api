import { Module } from '@nestjs/common';
import { FarmingDiaryController } from './farming-diary.controller.js';

@Module({ controllers: [FarmingDiaryController] })
export class FarmingDiaryModule {}
