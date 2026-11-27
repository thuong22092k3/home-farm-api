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
export class LogisticsController {
  constructor(private readonly store: PlatformStore) {}

  @Get('harvests/dashboard')
  dashboard(@Query('farmerId') farmerId?: string) {
    const plots = this.store
      .list('plots')
      .filter(
        (plot) =>
          !farmerId ||
          this.store.get('farms', String(plot.farmId)).farmerId === farmerId,
      );
    return {
      plots,
      upcomingOrders: this.store
        .list('orders')
        .filter((order) =>
          ['GROWING', 'READY_TO_HARVEST'].includes(String(order.status)),
        ),
      harvests: this.store.list('harvests', farmerId ? { farmerId } : {}),
    };
  }
  @Post('harvests')
  harvest(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, ['orderId', 'farmerId', 'actualYieldKg']);
    const order = this.store.get('orders', String(body.orderId));
    const harvest = this.store.create('harvests', {
      ...body,
      status: 'AWAITING_QA',
      harvestedAt: body.harvestedAt ?? new Date().toISOString(),
    });
    this.store.update('orders', order.id, {
      status: 'HARVESTED',
      harvestId: harvest.id,
    });
    return harvest;
  }
  @Post('quality-checks')
  quality(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, ['harvestId', 'inspectorId', 'result']);
    const harvest = this.store.get('harvests', String(body.harvestId));
    const check = this.store.create('qualityChecks', body);
    this.store.update('harvests', harvest.id, {
      status: body.result === 'PASSED' ? 'QA_PASSED' : 'QA_FAILED',
      qualityCheckId: check.id,
    });
    return check;
  }
  @Get('quality-checks')
  @Paginated('logistics.quality-checks')
  qualityChecks(@Query() query: Record<string, string>) {
    return this.store.list('qualityChecks', query);
  }

  @Post('shipments')
  shipment(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, ['orderId', 'method']);
    const order = this.store.get('orders', String(body.orderId));
    const harvest = this.store.get('harvests', String(order.harvestId));
    if (harvest.status !== 'QA_PASSED')
      throw new BadRequestException('Harvest must pass QA before fulfillment');
    const status =
      body.method === 'FARM_PICKUP' ? 'PICKUP_SCHEDULED' : 'READY_FOR_CARRIER';
    const shipment = this.store.create('shipments', {
      ...body,
      customerId: order.customerId,
      status,
      coldChain: body.method === 'HOME_DELIVERY',
    });
    this.store.update('orders', order.id, {
      status: 'FULFILLING',
      shipmentId: shipment.id,
    });
    return shipment;
  }
  @Get('shipments')
  @Paginated('logistics.shipments')
  shipments(@Query() query: Record<string, string>) {
    return this.store.list('shipments', query);
  }
  @Patch('shipments/:id/status')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('LOGISTICS', 'ADMIN', 'SUPER_ADMIN')
  shipmentStatus(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    const shipment = this.store.get('shipments', id);
    if (['DELIVERED', 'PICKED_UP'].includes(String(body.status))) {
      const order = this.store.get('orders', String(shipment.orderId));
      if (order.status === 'COMPLETED' && order.shipmentId === id)
        return shipment;
      if (order.status !== 'FULFILLING' || order.shipmentId !== id)
        throw new BadRequestException('Shipment is not active for this order');
      if (
        order.paymentMethod === 'COD' &&
        (body.status !== 'DELIVERED' || body.codCollected !== true)
      )
        throw new BadRequestException(
          'Confirm COD collection before completing delivery',
        );
      this.store.update('orders', order.id, {
        status: 'COMPLETED',
        completedAt: new Date().toISOString(),
        ...(order.paymentMethod === 'COD'
          ? { paymentStatus: 'PAID', paidAt: new Date().toISOString() }
          : {}),
      });
      const farm = this.store.get(
        'farms',
        String(this.store.get('plots', String(order.plotId)).farmId),
      );
      this.store.create('walletEntries', {
        farmerId: farm.farmerId,
        orderId: order.id,
        amount: Number(order.total) * 0.85,
        type: 'ORDER_REVENUE',
      });
      this.store.notify(
        String(order.customerId),
        'ORDER_COMPLETED',
        'Đơn hàng đã hoàn tất',
        { orderId: order.id },
      );
    }
    return this.store.update('shipments', id, { status: body.status });
  }
}
