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
export class CommerceController {
  constructor(private readonly store: PlatformStore) {}

  @Get('farms')
  @Paginated('commerce.farms')
  farms(@Query() query: Record<string, string>) {
    return this.store.list('farms', query);
  }
  @Get('farms/:id')
  farm(@Param('id') id: string) {
    return {
      ...this.store.get('farms', id),
      plots: this.store.list('plots', { farmId: id }),
    };
  }
  @Get('plots')
  @Paginated('commerce.plots')
  plots(@Query() query: Record<string, string>) {
    return this.store.list('plots', query);
  }
  @Get('plots/:id')
  plot(@Param('id') id: string) {
    return this.store.get('plots', id);
  }
  @Get('plans')
  @Paginated('commerce.plans')
  plans() {
    return this.store.list('plans');
  }

  @Post('orders')
  createOrder(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, [
      'customerId',
      'plotId',
      'planId',
      'fulfillmentMethod',
    ]);
    const plot = this.store.get('plots', String(body.plotId));
    if (plot.status !== 'AVAILABLE')
      throw new BadRequestException('Plot is not available');
    const plan = this.store.get('plans', String(body.planId));
    const discount = Number(body.discountAmount ?? 0);
    const total = Math.max(
      0,
      Number(plot.price) * Number(plan.priceMultiplier) - discount,
    );
    this.store.update('plots', plot.id, { status: 'RESERVED' });
    return this.store.create('orders', {
      ...body,
      total,
      status: 'PENDING_PAYMENT',
      paymentMethod: null,
      paymentStatus: 'PENDING',
      paymentExpiresAt: Date.now() + 15 * 60 * 1000,
      harvestDate: plot.expectedHarvestAt,
    });
  }
  @Get('orders')
  @Paginated('commerce.orders')
  orders(@Query() query: Record<string, string>) {
    return this.store.list('orders', query);
  }
  @Get('orders/:id')
  order(@Param('id') id: string) {
    return this.store.get('orders', id);
  }
  @Patch('orders/:id/confirm')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('FARMER')
  confirm(@Param('id') id: string, @Body() body: Record<string, unknown>) {
    const order = this.store.get('orders', id);
    if (
      order.status !== 'PAID' &&
      !(
        order.status === 'AWAITING_FARMER_CONFIRMATION' &&
        order.paymentMethod === 'COD'
      )
    )
      throw new BadRequestException('Order is not ready for confirmation');
    this.store.update('plots', String(order.plotId), {
      status: 'ADOPTED',
      customerId: order.customerId,
    });
    this.store.notify(
      String(order.customerId),
      'ORDER_CONFIRMED',
      'Nông dân đã xác nhận đơn hàng',
      { orderId: id },
    );
    return this.store.update('orders', id, {
      status: 'CONFIRMED',
      confirmedBy: body.farmerId,
    });
  }
  @Patch('orders/:id/cancel')
  cancel(@Param('id') id: string, @Body() body: Record<string, unknown>) {
    const order = this.store.get('orders', id);
    if (
      ['HARVESTED', 'COMPLETED', 'EXPIRED', 'CANCELLED'].includes(
        String(order.status),
      )
    )
      throw new BadRequestException('Order can no longer be cancelled');
    this.store.update('plots', String(order.plotId), {
      status: 'AVAILABLE',
      customerId: null,
    });
    return this.store.update('orders', id, {
      status: 'CANCELLED',
      cancelReason: body.reason,
    });
  }

  @Post('contracts/:orderId/activate')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('FARMER')
  activate(
    @Param('orderId') orderId: string,
    @Body() body: Record<string, unknown>,
  ) {
    const order = this.store.get('orders', orderId);
    if (order.status !== 'CONFIRMED')
      throw new BadRequestException('Order must be confirmed first');
    const existing = this.store.findOne(
      'contracts',
      (item) => item.orderId === orderId,
    );
    if (existing) return existing;
    const contract = this.store.create('contracts', {
      orderId,
      customerId: order.customerId,
      plotId: order.plotId,
      status: 'ACTIVE',
      seasonStartedAt: body.seasonStartedAt ?? new Date().toISOString(),
      certificateName: body.certificateName,
    });
    this.store.update('orders', orderId, { status: 'GROWING' });
    this.store.notify(
      String(order.customerId),
      'SEASON_STARTED',
      'Vụ mùa đã được khởi tạo',
      { contractId: contract.id },
    );
    return contract;
  }
  @Get('contracts')
  @Paginated('commerce.contracts')
  contracts(@Query() query: Record<string, string>) {
    return this.store.list('contracts', query);
  }
}
