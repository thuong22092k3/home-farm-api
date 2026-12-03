import { FarmingDiaryModule } from '../modules/farming-diary/farming-diary.module.js';
import { bootstrapService } from './bootstrap.js';
await bootstrapService(FarmingDiaryModule, 'farming');
