import { AppModule } from '../app.module.js';
import { bootstrapService } from './bootstrap.js';
await bootstrapService(AppModule, 'core', true);
