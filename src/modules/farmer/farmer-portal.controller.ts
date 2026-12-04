import { withHarvestProgress } from '../logistics/order-harvest-progress.js';
import { FarmerScope } from './farmer-scope.js';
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
import { CurrentUser } from '../../platform/auth/current-user.decorator.js';
import { PortalAuthGuard } from '../../platform/auth/portal-auth.guard.js';
import { Roles } from '../../platform/auth/roles.decorator.js';
import { RolesGuard } from '../../platform/auth/roles.guard.js';
import type { Entity } from '../../platform/domain.js';
import { PlatformStore } from '../../platform/platform-store.service.js';

@Controller('farmer')
@UseGuards(PortalAuthGuard, RolesGuard)
@Roles('FARMER')
export class FarmerPortalController extends FarmerScope {
  constructor(store: PlatformStore) {
    super(store);
  }

  @Get('dashboard')
  dashboard(@CurrentUser() farmer: Entity) {
    const farms = this.farmerFarms(farmer.id);
    const plots = this.farmerPlots(farmer.id);
    const plotIds = new Set(plots.map((item) => item.id));
    const orders = this.store
      .list('orders')
      .filter((item) => plotIds.has(String(item.plotId)));
    const readings = this.store
      .list('iotReadings')
      .filter((item) => plotIds.has(String(item.plotId)));
    const latestReading = readings.sort((a, b) =>
      String(b.measuredAt).localeCompare(String(a.measuredAt)),
    )[0];
    return {
      metrics: {
        farms: farms.length,
        totalPlots: plots.length,
        adoptedPlots: plots.filter(
          (item) => item.status === 'ADOPTED' || item.status === 'GROWING',
        ).length,
        availablePlots: plots.filter((item) => item.status === 'AVAILABLE')
          .length,
        pendingOrders: orders.filter((item) => item.status === 'PAID').length,
        activeOrders: orders.filter((item) =>
          ['CONFIRMED', 'GROWING', 'HARVESTED', 'FULFILLING'].includes(
            String(item.status),
          ),
        ).length,
        expectedRevenue: orders
          .filter(
            (item) => !['CANCELLED', 'REFUNDED'].includes(String(item.status)),
          )
          .reduce((sum, item) => sum + Number(item.total), 0),
      },
      latestReading,
      upcomingHarvests: plots
        .filter((item) => item.expectedHarvestAt)
        .sort((a, b) =>
          String(a.expectedHarvestAt).localeCompare(
            String(b.expectedHarvestAt),
          ),
        )
        .slice(0, 5),
      tasks: this.buildTasks(farmer.id, orders, plots),
    };
  }

  @Get('orders')
  @Paginated('farmer-portal.orders')
  orders(
    @CurrentUser() farmer: Entity,
    @Query() query: Record<string, string>,
  ): Entity[] {
    const { plotId, ...filters } = query;
    const plots = new Map(this.farmerPlots(farmer.id).map((plot) => [plot.id, plot]));
    return this.store.list('orders', filters).flatMap((order) => {
      const plot = plots.get(String(order.plotId));
      return plot && (!plotId || plotId === plot.id)
        ? [{ ...order, plotName: plot.name ?? plot.cropType }]
        : [];
    });
  }

  @Get('orders/new')
  @Paginated('farmer-portal.new-orders')
  newOrders(@CurrentUser() farmer: Entity, @Query() query: Record<string, string>) {
    return this.orders(farmer, query).filter(
      (order) => this.isReadyForConfirmation(order),
    );
  }

  @Get('orders/:id')
  order(@Param('id') id: string, @CurrentUser() farmer: Entity) {
    const order = this.store.get('orders', id);
    this.assertOwnsPlot(farmer.id, String(order.plotId));
    return {
      ...withHarvestProgress(this.store, order),
      plot: this.store.get('plots', String(order.plotId)),
      payment: this.store.findOne('payments', (item) => item.orderId === id),
      contract: this.store.findOne('contracts', (item) => item.orderId === id),
    };
  }

  @Patch('orders/:id/confirm')
  confirmOrder(@Param('id') id: string, @CurrentUser() farmer: Entity) {
    const order = this.store.get('orders', id);
    this.assertOwnsPlot(farmer.id, String(order.plotId));
    if (!this.isReadyForConfirmation(order))
      throw new ForbiddenException('Order is not ready for confirmation');
    this.store.update('plots', String(order.plotId), {
      status: 'ADOPTED',
      customerId: order.customerId,
    });
    const updated = this.store.update('orders', id, {
      status: 'CONFIRMED',
      confirmedBy: farmer.id,
    });
    this.store.notify(
      String(order.customerId),
      'ORDER_CONFIRMED',
      'Nhà vườn đã xác nhận đơn hàng',
      { orderId: id },
    );
    return updated;
  }

  private isReadyForConfirmation(order: Entity) {
    return (
      order.status === 'PAID' ||
      (order.status === 'AWAITING_FARMER_CONFIRMATION' &&
        order.paymentMethod === 'COD')
    );
  }

  @Get('plots')
  @Paginated('farmer-portal.plots')
  plots(@CurrentUser() farmer: Entity, @Query() query: Record<string, string>) {
    const farmIds = new Set(this.farmerFarms(farmer.id).map((item) => item.id));
    return this.store
      .list('plots', query)
      .filter((item) => farmIds.has(String(item.farmId)));
  }

  @Get('farms')
  farms(@CurrentUser() farmer: Entity) {
    return this.farmerFarms(farmer.id);
  }

  @Get('plots/:id')
  plot(@Param('id') id: string, @CurrentUser() farmer: Entity) {
    this.assertOwnsPlot(farmer.id, id);
    const plot = this.store.get('plots', id);
    const latest = (collection: 'diaries' | 'iotReadings', field: string) =>
      this.store.list(collection, { plotId: id })
        .sort((a, b) => String(b[field] ?? b.createdAt).localeCompare(String(a[field] ?? a.createdAt)))[0];
    return {
      ...plot,
      farm: this.store.get('farms', String(plot.farmId)),
      latestDiary: latest('diaries', 'occurredAt'),
      latestReading: latest('iotReadings', 'measuredAt'),
    };
  }

  private plotFields(body: Record<string, unknown>) {
    const fields: Record<string, unknown> = {};
    for (const key of ['farmId', 'cropType', 'season', 'expectedHarvestAt', 'kind']) {
      if (!(key in body)) continue;
      const value = body[key];
      if (typeof value !== 'string' || !value.trim() || value.length > 180)
        throw new BadRequestException('Thông tin cây hoặc lô không hợp lệ.');
      fields[key] = value.trim();
    }
    if (fields.kind && !['TREE', 'LOT'].includes(String(fields.kind)))
      throw new BadRequestException('Loại hồ sơ không hợp lệ.');
    if (fields.expectedHarvestAt && !Number.isFinite(Date.parse(String(fields.expectedHarvestAt))))
      throw new BadRequestException('Ngày thu hoạch không hợp lệ.');
    if ('price' in body) {
      if (typeof body.price !== 'number' || !Number.isFinite(body.price) || body.price <= 0)
        throw new BadRequestException('Giá phải lớn hơn 0.');
      fields.price = body.price;
    }
    if ('imageUrls' in body) {
      if (!Array.isArray(body.imageUrls) || body.imageUrls.length > 10 ||
          body.imageUrls.some((url: unknown) => typeof url !== 'string' || url.length > 2048 ||
            !/^(https?:\/\/|\/images\/)/i.test(url)))
        throw new BadRequestException('Chọn tối đa 10 ảnh hợp lệ.');
      fields.imageUrls = [...new Set(body.imageUrls)];
      fields.imageUrl = body.imageUrls[0] ?? null;
    }
    return fields;
  }

  @Post('plots')
  createPlot(
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    this.store.requireFields(body, ['farmId', 'cropType', 'season', 'price']);
    this.assertOwnsFarm(farmer.id, String(body.farmId));
    const plot = this.store.create('plots', {
      ...this.plotFields(body),
      status: 'PENDING_APPROVAL',
    });
    const approval = this.store.create('approvals', {
      type: 'PLOT',
      resourceId: plot.id,
      submittedBy: farmer.id,
      status: 'PENDING',
    });
    return { plot, approval };
  }

  @Patch('plots/:id')
  updatePlot(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    this.assertOwnsPlot(farmer.id, id);
    const fields = this.plotFields(body);
    delete fields.farmId;
    return this.store.update('plots', id, fields);
  }

  @Get('livestreams')
  @Paginated('farmer-portal.livestreams')
  livestreams(
    @CurrentUser() farmer: Entity,
    @Query() query: Record<string, string>,
  ) {
    return this.store.list('liveStreams', { ...query, farmerId: farmer.id });
  }

  @Post('livestreams')
  createLivestream(
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    this.store.requireFields(body, ['farmId', 'title', 'streamUrl']);
    this.assertOwnsFarm(farmer.id, String(body.farmId));
    const livestream = this.store.create('liveStreams', {
      ...body,
      farmerId: farmer.id,
      status: 'PENDING_APPROVAL',
      viewerCount: 0,
    });
    const approval = this.store.create('approvals', {
      type: 'LIVESTREAM',
      resourceId: livestream.id,
      submittedBy: farmer.id,
      status: 'PENDING',
    });
    return { livestream, approval };
  }

  @Patch('livestreams/:id')
  updateLivestream(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    const livestream = this.store.get('liveStreams', id);
    if (livestream.farmerId !== farmer.id)
      throw new ForbiddenException('Livestream does not belong to this farmer');
    return this.store.update('liveStreams', id, body);
  }

  @Get('wallet')
  wallet(@CurrentUser() farmer: Entity) {
    const entries = this.store.list('walletEntries', { farmerId: farmer.id });
    return {
      balance: entries.reduce((sum, item) => sum + Number(item.amount), 0),
      entries,
      payouts: this.store.list('payouts', { farmerId: farmer.id }),
    };
  }

  @Post('wallet/payouts')
  requestPayout(
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    this.store.requireFields(body, ['amount', 'bankAccount']);
    return this.store.create('payouts', {
      ...body,
      farmerId: farmer.id,
      status: 'REQUESTED',
    });
  }

  @Get('reports')
  reports(@CurrentUser() farmer: Entity) {
    const plots = this.farmerPlots(farmer.id);
    const plotIds = new Set(plots.map((item) => item.id));
    const orders = this.store
      .list('orders')
      .filter((item) => plotIds.has(String(item.plotId)));
    const diaries = this.store.list('diaries', { farmerId: farmer.id });
    const harvests = this.store.list('harvests', { farmerId: farmer.id });
    return {
      totalRevenue: orders
        .filter(
          (item) => !['CANCELLED', 'REFUNDED'].includes(String(item.status)),
        )
        .reduce((sum, item) => sum + Number(item.total), 0),
      actualYieldKg: harvests.reduce(
        (sum, item) => sum + Number(item.actualYieldKg),
        0,
      ),
      diaryUpdates: diaries.length,
      completedOrders: orders.filter((item) => item.status === 'COMPLETED')
        .length,
      plots,
    };
  }

  private buildTasks(farmerId: string, orders: Entity[], plots: Entity[]) {
    const tasks: Record<string, unknown>[] = [];
    for (const order of orders.filter((item) => item.status === 'PAID'))
      tasks.push({
        type: 'CONFIRM_ORDER',
        orderId: order.id,
        priority: 'HIGH',
      });
    for (const plot of plots.filter((item) => item.status === 'GROWING')) {
      const updates = this.store.list('diaries', {
        farmerId,
        plotId: plot.id,
      }).length;
      if (updates < 3)
        tasks.push({
          type: 'UPDATE_DIARY',
          plotId: plot.id,
          updatesThisWeek: updates,
        });
    }
    return tasks;
  }
}
