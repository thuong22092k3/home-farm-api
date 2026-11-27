import { Paginated } from '../../platform/pagination.js';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { PlatformStore } from '../../platform/platform-store.service.js';
import { PortalAuthGuard } from '../../platform/auth/portal-auth.guard.js';
import { RolesGuard } from '../../platform/auth/roles.guard.js';
import { Roles } from '../../platform/auth/roles.decorator.js';

@Controller()
export class PaymentController {
  constructor(private readonly store: PlatformStore) {}

  @Post('payments/intents')
  createIntent(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, ['orderId', 'provider']);
    const order = this.store.get('orders', String(body.orderId));
    if (order.status !== 'PENDING_PAYMENT')
      throw new BadRequestException('Order is not awaiting payment');
    const payment = this.store.create('payments', {
      orderId: order.id,
      customerId: order.customerId,
      provider: body.provider,
      amount: order.total,
      status: 'PENDING',
      providerReference: null,
    });
    return {
      ...payment,
      checkoutUrl: `https://sandbox.payment.local/${String(body.provider).toLowerCase()}/${payment.id}`,
    };
  }
  @Post('payments/webhooks/:provider')
  webhook(
    @Param('provider') provider: string,
    @Body() body: Record<string, unknown>,
  ) {
    this.store.requireFields(body, ['paymentId', 'status']);
    const payment = this.store.get('payments', String(body.paymentId));
    const status = String(body.status).toUpperCase();
    const updated = this.store.update('payments', payment.id, {
      status,
      provider,
      providerReference: body.providerReference,
    });
    if (status === 'SUCCEEDED') {
      const order = this.store.update('orders', String(payment.orderId), {
        status: 'PAID',
        paidAt: new Date().toISOString(),
      });
      this.store.notify(
        String(order.customerId),
        'PAYMENT_SUCCEEDED',
        'Thanh toán thành công',
        { orderId: order.id },
      );
    }
    return updated;
  }
  @Get('payments')
  @Paginated('payment.payments')
  list(@Query() query: Record<string, string>) {
    return this.store.list('payments', query);
  }
  @Post('payments/:id/refund')
  refund(@Param('id') id: string, @Body() body: Record<string, unknown>) {
    const payment = this.store.get('payments', id);
    if (payment.status !== 'SUCCEEDED')
      throw new BadRequestException('Only successful payments can be refunded');
    this.store.update('orders', String(payment.orderId), {
      status: 'REFUNDED',
    });
    return this.store.update('payments', id, {
      status: 'REFUNDED',
      refundReason: body.reason,
    });
  }

  @Get('farmer-wallet/:farmerId')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('FARMER', 'ADMIN')
  wallet(@Param('farmerId') farmerId: string) {
    const entries = this.store.list('walletEntries', { farmerId });
    return {
      farmerId,
      balance: entries.reduce((sum, item) => sum + Number(item.amount), 0),
      entries,
      payouts: this.store.list('payouts', { farmerId }),
    };
  }
  @Post('farmer-wallet/payouts')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('FARMER')
  payout(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, ['farmerId', 'amount', 'bankAccount']);
    return this.store.create('payouts', { ...body, status: 'REQUESTED' });
  }
  @Patch('farmer-wallet/payouts/:id')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('ADMIN')
  updatePayout(@Param('id') id: string, @Body() body: Record<string, unknown>) {
    return this.store.update('payouts', id, body);
  }
}
