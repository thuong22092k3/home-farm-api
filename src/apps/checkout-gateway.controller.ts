import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpException,
  NotFoundException,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../platform/auth/current-user.decorator.js';
import { PortalAuthGuard } from '../platform/auth/portal-auth.guard.js';
import { Roles } from '../platform/auth/roles.decorator.js';
import { RolesGuard } from '../platform/auth/roles.guard.js';
import type { Entity } from '../platform/domain.js';
import { ManualPlatformTransaction } from '../platform/platform-persistence.interceptor.js';
import { PlatformStore } from '../platform/platform-store.service.js';

@Controller('payments')
export class CheckoutGatewayController {
  constructor(private readonly store: PlatformStore) {}

  @Post('intents')
  @ManualPlatformTransaction()
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('CUSTOMER')
  async create(
    @Body() body: Record<string, unknown>,
    @CurrentUser() customer: Entity,
    @Headers('authorization') authorization?: string,
    @Headers('x-user-id') legacyUserId?: string,
  ) {
    await this.store.run(() => {
      this.store.requireFields(body, ['orderId', 'provider']);
      const order = this.store.get('orders', String(body.orderId));
      if (order.customerId !== customer.id)
        throw new NotFoundException('Order not found');
      if (order.status !== 'PENDING_PAYMENT')
        throw new BadRequestException('Order is not awaiting payment');
    });
    const origin = process.env.HOMEFARM_PAYMENT_URL;
    if (!origin)
      throw new BadGatewayException('Payment service is not configured');
    let response: Response;
    let result: Record<string, unknown>;
    try {
      response = await fetch(new URL('/api/v1/payments/intents', origin), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(authorization ? { authorization } : {}),
          ...(legacyUserId ? { 'x-user-id': legacyUserId } : {}),
        },
        body: JSON.stringify({
          orderId: body.orderId,
          provider: body.provider,
        }),
        signal: AbortSignal.timeout(35_000),
      });
      result = (await response.json()) as Record<string, unknown>;
    } catch {
      throw new BadGatewayException('Payment service is unavailable');
    }
    if (!response.ok) throw new HttpException(result, response.status);
    return result;
  }
}
