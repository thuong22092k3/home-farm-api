import { FarmerFarmingController } from './farmer-farming.controller.js';
import { Module } from '@nestjs/common';
import { FarmingDiaryController } from './farming-diary.controller.js';

@Module({ controllers: [FarmingDiaryController, FarmerFarmingController] })
export class FarmingDiaryModule {}
