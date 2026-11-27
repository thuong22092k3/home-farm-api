import { Paginated } from '../../platform/pagination.js';
import {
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
export class FarmerPortalController {
  constructor(private readonly store: PlatformStore) {}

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
  ) {
    const plotIds = new Set(this.farmerPlots(farmer.id).map((item) => item.id));
    return this.store
      .list('orders', query)
      .filter((item) => plotIds.has(String(item.plotId)));
  }

  @Get('orders/:id')
  order(@Param('id') id: string, @CurrentUser() farmer: Entity) {
    const order = this.store.get('orders', id);
    this.assertOwnsPlot(farmer.id, String(order.plotId));
    return {
      ...order,
      plot: this.store.get('plots', String(order.plotId)),
      payment: this.store.findOne('payments', (item) => item.orderId === id),
      contract: this.store.findOne('contracts', (item) => item.orderId === id),
    };
  }

  @Patch('orders/:id/confirm')
  confirmOrder(@Param('id') id: string, @CurrentUser() farmer: Entity) {
    const order = this.store.get('orders', id);
    this.assertOwnsPlot(farmer.id, String(order.plotId));
    if (
      order.status !== 'PAID' &&
      !(
        order.status === 'AWAITING_FARMER_CONFIRMATION' &&
        order.paymentMethod === 'COD'
      )
    )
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

  @Get('plots')
  @Paginated('farmer-portal.plots')
  plots(@CurrentUser() farmer: Entity, @Query() query: Record<string, string>) {
    const farmIds = new Set(this.farmerFarms(farmer.id).map((item) => item.id));
    return this.store
      .list('plots', query)
      .filter((item) => farmIds.has(String(item.farmId)));
  }

  @Post('plots')
  createPlot(
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    this.store.requireFields(body, ['farmId', 'cropType', 'season', 'price']);
    this.assertOwnsFarm(farmer.id, String(body.farmId));
    const plot = this.store.create('plots', {
      ...body,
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
    return this.store.update('plots', id, body);
  }

  @Get('journal')
  @Paginated('farmer-portal.journal')
  journal(
    @CurrentUser() farmer: Entity,
    @Query() query: Record<string, string>,
  ) {
    return this.store.list('diaries', { ...query, farmerId: farmer.id });
  }

  @Post('journal')
  createJournal(
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    this.store.requireFields(body, ['plotId', 'activityType']);
    this.assertOwnsPlot(farmer.id, String(body.plotId));
    const diary = this.store.create('diaries', {
      ...body,
      farmerId: farmer.id,
      mediaUrls: body.mediaUrls ?? [],
      syncStatus: 'SYNCED',
      aiAnalysisStatus: 'PENDING',
      occurredAt: body.occurredAt ?? new Date().toISOString(),
    });
    const plot = this.store.get('plots', String(body.plotId));
    if (typeof plot.customerId === 'string')
      this.store.notify(
        plot.customerId,
        'DIARY_UPDATED',
        'Nhật ký cây trồng có cập nhật mới',
        { diaryId: diary.id, plotId: plot.id },
      );
    return diary;
  }

  @Post('journal/sync')
  syncJournal(
    @Body() body: { entries?: Record<string, unknown>[] },
    @CurrentUser() farmer: Entity,
  ) {
    return (body.entries ?? []).map((entry) =>
      this.createJournal(entry, farmer),
    );
  }

  @Get('iot')
  iot(@CurrentUser() farmer: Entity, @Query() query: Record<string, string>) {
    const plotIds = new Set(this.farmerPlots(farmer.id).map((item) => item.id));
    const readings = this.store
      .list('iotReadings', query)
      .filter((item) => plotIds.has(String(item.plotId)));
    return {
      readings,
      alerts: readings.filter(
        (item) =>
          Number(item.soilMoisture) < 35 || Number(item.temperature) > 35,
      ),
    };
  }

  @Get('ai')
  @Paginated('farmer-portal.ai')
  ai(@CurrentUser() farmer: Entity) {
    const plotIds = new Set(this.farmerPlots(farmer.id).map((item) => item.id));
    return this.store
      .list('diaries')
      .filter(
        (item) =>
          plotIds.has(String(item.plotId)) &&
          item.aiAnalysisStatus === 'COMPLETED',
      );
  }

  @Post('ai/:diaryId/confirm')
  confirmAi(
    @Param('diaryId') diaryId: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    const diary = this.store.get('diaries', diaryId);
    this.assertOwnsPlot(farmer.id, String(diary.plotId));
    return this.store.update('diaries', diaryId, {
      farmerValidation: body.decision,
      farmerNote: body.note,
      validatedAt: new Date().toISOString(),
    });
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

  @Get('harvests')
  @Paginated('farmer-portal.harvests')
  harvests(@CurrentUser() farmer: Entity) {
    return {
      harvests: this.store.list('harvests', { farmerId: farmer.id }),
      qualityChecks: this.store.list('qualityChecks').filter((check) => {
        const harvest = this.store.findOne(
          'harvests',
          (item) => item.id === check.harvestId,
        );
        return harvest?.farmerId === farmer.id;
      }),
      upcomingPlots: this.farmerPlots(farmer.id).filter(
        (item) => item.expectedHarvestAt,
      ),
    };
  }

  @Post('harvests')
  createHarvest(
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    this.store.requireFields(body, ['orderId', 'actualYieldKg']);
    const order = this.store.get('orders', String(body.orderId));
    this.assertOwnsPlot(farmer.id, String(order.plotId));
    const harvest = this.store.create('harvests', {
      ...body,
      farmerId: farmer.id,
      status: 'AWAITING_QA',
      harvestedAt: body.harvestedAt ?? new Date().toISOString(),
    });
    this.store.update('orders', order.id, {
      status: 'HARVESTED',
      harvestId: harvest.id,
    });
    return harvest;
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

  private farmerFarms(farmerId: string) {
    return this.store.list('farms', { farmerId });
  }

  private farmerPlots(farmerId: string) {
    const farmIds = new Set(this.farmerFarms(farmerId).map((item) => item.id));
    return this.store
      .list('plots')
      .filter((item) => farmIds.has(String(item.farmId)));
  }

  private assertOwnsFarm(farmerId: string, farmId: string) {
    const farm = this.store.get('farms', farmId);
    if (farm.farmerId !== farmerId)
      throw new ForbiddenException('Farm does not belong to this farmer');
  }

  private assertOwnsPlot(farmerId: string, plotId: string) {
    const plot = this.store.get('plots', plotId);
    this.assertOwnsFarm(farmerId, String(plot.farmId));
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
