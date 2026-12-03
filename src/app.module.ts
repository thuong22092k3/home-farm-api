import { Module } from '@nestjs/common';
import { createObserveModule } from '@nestjs/observe';
import { CheckoutGatewayController } from './apps/checkout-gateway.controller.js';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PaymentModule } from './modules/payment/payment.module.js';
import { FarmingDiaryModule } from './modules/farming-diary/farming-diary.module.js';
import { LogisticsModule } from './modules/logistics/logistics.module.js';
import { NotificationModule } from './modules/notification/notification.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { PlatformModule } from './platform/platform.module.js';
import { CommerceModule } from './modules/commerce/commerce.module.js';
import { LivestreamModule } from './modules/livestream/livestream.module.js';
import { MarketplaceModule } from './modules/marketplace/marketplace.module.js';
import { AdminModule } from './modules/admin/admin.module.js';
import { FarmerModule } from './modules/farmer/farmer.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    PlatformModule,
    // Distributed tracing, auto-correlated logs, request/job metrics, error
    // telemetry, alarms, and more — out of the box. Sign up at https://observe.nestjs.com
    ObserveModule.forRoot({
      appKey: 'YOUR_APP_KEY',
      appSecret: 'YOUR_APP_SECRET',
      serviceId: 'home-farm-api',
    }),
    ...(process.env.HOMEFARM_SPLIT_MODE === 'true'
      ? []
      : [
          PaymentModule,
          FarmingDiaryModule,
          LogisticsModule,
          NotificationModule,
        ]),
    AuthModule,
    CommerceModule,
    LivestreamModule,
    MarketplaceModule,
    AdminModule,
    FarmerModule,
  ],
  controllers: [
    AppController,
    ...(process.env.HOMEFARM_SPLIT_MODE === 'true'
      ? [CheckoutGatewayController]
      : []),
  ],
  providers: [AppService],
})
export class AppModule {}
