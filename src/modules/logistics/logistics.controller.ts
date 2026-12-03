import { createShipment } from './create-shipment.js';
import {
  emit,
  recordFulfillment,
} from '../../platform/events/domain-events.js';
import { Paginated } from '../../platform/pagination.js';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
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
import type { Entity } from '../../platform/domain.js';
import { CurrentUser } from '../../platform/auth/current-user.decorator.js';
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
    if (
      order.status === 'COMPLETED' ||
      (typeof order.shipmentId === 'string' &&
        ['DELIVERED', 'PICKED_UP'].includes(
          String(this.store.get('shipments', order.shipmentId).status),
        ))
    )
      throw new BadRequestException('This order has already been handed over');
    return createShipment(this.store, order, body);
  }
  @Get('shipments')
  @Paginated('logistics.shipments')
  shipments(@Query() query: Record<string, string>) {
    return this.store.list('shipments', query);
  }
  @Patch('shipments/orders/:orderId/receipt')
  @UseGuards(PortalAuthGuard)
  confirmReceipt(
    @Param('orderId') orderId: string,
    @CurrentUser() actor: Entity,
  ) {
    let order = this.store.get('orders', orderId);
    if (order.customerId !== actor.id)
      throw new ForbiddenException('Đơn hàng không thuộc tài khoản của bạn.');
    if (order.status === 'COMPLETED') return { status: order.status };
    if (!['HARVESTED', 'FULFILLING'].includes(String(order.status)))
      throw new BadRequestException('Đơn hàng chưa được bàn giao.');
    const harvest = this.store.get('harvests', String(order.harvestId));
    if (harvest.orderId !== order.id || !harvest.handedOverAt)
      throw new BadRequestException('Đơn hàng chưa được bàn giao.');
    if (!['PAID', 'SUCCEEDED'].includes(String(order.paymentStatus)))
      throw new BadRequestException('Đơn hàng chưa được xác nhận thanh toán.');

    let shipment: Entity;
    if (order.status === 'HARVESTED' && !order.shipmentId) {
      const method = order.fulfillmentMethod;
      if (method !== 'HOME_DELIVERY' && method !== 'FARM_PICKUP')
        throw new BadRequestException('Đơn hàng chưa có hình thức nhận hàng.');
      shipment = createShipment(this.store, order, { orderId, method });
      order = this.store.get('orders', orderId);
    } else {
      shipment = this.store.get('shipments', String(order.shipmentId));
    }
    if (
      shipment.orderId !== order.id ||
      ['CANCELLED', 'FAILED', 'RETURNED'].includes(String(shipment.status))
    )
      throw new BadRequestException(
        'Đơn hàng chưa sẵn sàng xác nhận nhận hàng.',
      );
    const status =
      shipment.method === 'FARM_PICKUP' ? 'PICKED_UP' : 'DELIVERED';
    return this.updateShipmentStatus(shipment, order, { status });
  }

  @Patch('shipments/:id/status')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('LOGISTICS', 'ADMIN', 'SUPER_ADMIN', 'FARMER')
  shipmentStatus(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    const shipment = this.store.get('shipments', id);
    const order = this.store.get('orders', String(shipment.orderId));
    if (actor.role === 'FARMER') {
      const plot = this.store.get('plots', String(order.plotId));
      if (this.store.get('farms', String(plot.farmId)).farmerId !== actor.id)
        throw new ForbiddenException('Shipment does not belong to this farmer');
    }
    return this.updateShipmentStatus(shipment, order, body);
  }

  private updateShipmentStatus(
    shipment: Entity,
    order: Entity,
    body: Record<string, unknown>,
  ) {
    const id = shipment.id;
    const proof =
      typeof body.proofUrl === 'string' ? { proofUrl: body.proofUrl } : {};
    if (['DELIVERED', 'PICKED_UP'].includes(String(shipment.status)))
      return shipment;
    if (['DELIVERED', 'PICKED_UP'].includes(String(body.status))) {
      if (order.status === 'COMPLETED' && order.shipmentId === id)
        return shipment;
      if (order.status !== 'FULFILLING' || order.shipmentId !== id)
        throw new BadRequestException('Shipment is not active for this order');
      const codCollected =
        order.paymentMethod === 'COD' &&
        !['PAID', 'SUCCEEDED'].includes(String(order.paymentStatus));
      if (
        codCollected &&
        (body.status !== 'DELIVERED' || body.codCollected !== true)
      )
        throw new BadRequestException(
          'Confirm COD collection before completing delivery',
        );
      const completedAt = new Date().toISOString();
      if (process.env.HOMEFARM_SPLIT_MODE === 'true') {
        emit(this.store, 'fulfillment.completed.v1', order.id, {
          orderId: order.id,
          shipmentId: id,
          customerId: String(order.customerId),
          codCollected,
        });
        return this.store.update('shipments', id, {
          status: body.status,
          completedAt,
          ...proof,
        });
      }
      recordFulfillment(this.store, order, completedAt, codCollected);
      this.store.notify(
        String(order.customerId),
        'ORDER_COMPLETED',
        'Đơn hàng đã hoàn tất',
        { orderId: order.id },
      );
      return this.store.update('shipments', id, {
        status: body.status,
        completedAt,
        ...proof,
      });
    }
    return this.store.update('shipments', id, {
      status: body.status,
      ...proof,
    });
  }
}
