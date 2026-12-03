import { NotificationModule } from '../modules/notification/notification.module.js';
import { bootstrapService } from './bootstrap.js';
await bootstrapService(NotificationModule, 'notification');
