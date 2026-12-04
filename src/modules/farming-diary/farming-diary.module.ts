import { FruitCountWorker } from './fruit-count-worker.js';
import { FarmerFarmingController } from './farmer-farming.controller.js';
import { Module } from '@nestjs/common';
import { FarmingDiaryController } from './farming-diary.controller.js';

@Module({
  providers: [FruitCountWorker],
  controllers: [FarmingDiaryController, FarmerFarmingController],
})
export class FarmingDiaryModule {}
