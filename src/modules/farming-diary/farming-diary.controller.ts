import { emit } from '../../platform/events/domain-events.js';
import { fruitObservationSummary, saveDiary } from './save-diary.js';
import { Paginated } from '../../platform/pagination.js';
import {
  BadRequestException,
  NotFoundException,
  Body,
  UseGuards,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { PlatformStore } from '../../platform/platform-store.service.js';

import { FarmerScope } from '../farmer/farmer-scope.js';
import { CurrentUser } from '../../platform/auth/current-user.decorator.js';
import { PortalAuthGuard } from '../../platform/auth/portal-auth.guard.js';
import { RolesGuard } from '../../platform/auth/roles.guard.js';
import { Roles } from '../../platform/auth/roles.decorator.js';
import { type Entity, orderInventoryPlotIds, orderJournalPlotId } from '../../platform/domain.js';

function customerDiary(entry: Entity) {
  const {
    orderId,
    fruitCount,
    aiAnalysisStatus,
    analysisClaim,
    analysisLeaseUntil,
    farmerValidation,
    farmerNote,
    fruitCountImageUrl,
    confirmedFruitCount,
    model,
    validatedAt,
    fruitObservations,
    fruitSampleTotal,
    fruitSampleTreeId,
    representativeSample,
    orderTreeGroup,
    ...diary
  } = entry;
  const observation = fruitObservationSummary(entry);
  const published = observation ? { ...diary, fruitObservation: observation } : diary;
  return typeof confirmedFruitCount === 'number'
    ? { ...published, confirmedFruitCount, fruitCountImageUrl, validatedAt }
    : published;
}

@Controller()
export class FarmingDiaryController extends FarmerScope {
  constructor(store: PlatformStore) {
    super(store);
  }

  @Post('diaries')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('FARMER')
  create(@Body() body: Record<string, unknown>, @CurrentUser() farmer: Entity) {
    this.store.requireFields(body, ['plotId', 'activityType']);
    this.assertOwnsPlot(farmer.id, String(body.plotId));
    return saveDiary(this.store, {
      ...body,
      orderId: undefined,
      farmerId: farmer.id,
    });
  }
  @Post('diaries/sync')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('FARMER')
  sync(
    @Body() body: { entries?: Record<string, unknown>[] },
    @CurrentUser() farmer: Entity,
  ) {
    const records = [];
    for (const entry of body.entries ?? [])
      records.push(this.create(entry, farmer));
    return records;
  }
  @Get('diaries')
  @Paginated('farming-diary.diaries')
  list(@Query() query: Record<string, string>) {
    return this.store.list('diaries', query).filter((entry) => entry.orderTreeGroup !== true).map(customerDiary);
  }
  @Get('plots/:plotId/timeline')
  timeline(@Param('plotId') plotId: string) {
    return {
      plot: this.store.get('plots', plotId),
      diaries: this.store.list('diaries', { plotId }).filter((entry) => entry.orderTreeGroup !== true).map(customerDiary),
      iotReadings: this.store.list('iotReadings', { plotId }),
    };
  }
  @Get('orders/:id/timeline')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('CUSTOMER')
  orderTimeline(@Param('id') id: string, @CurrentUser() customer: Entity) {
    const order = this.store.get('orders', id);
    if (order.customerId !== customer.id || order.adoptionKind !== 'TREE_GROUP' ||
        !['CONFIRMED', 'GROWING', 'READY_TO_HARVEST', 'HARVESTED', 'FULFILLING', 'SHIPPING', 'COMPLETED'].includes(String(order.status)))
      throw new NotFoundException('Không tìm thấy nhật ký đơn hàng.');
    const plotId = orderJournalPlotId(order);
    const journalPlotIds = new Set([plotId, ...orderInventoryPlotIds(order)]);
    return {
      plot: this.store.get('plots', plotId),
      diaries: this.store.list('diaries', { orderId: id })
        .filter((diary) => journalPlotIds.has(String(diary.plotId)))
        .map(customerDiary),
      iotReadings: this.store.list('iotReadings', { plotId }),
    };
  }
  @Post('diaries/:id/ai-analysis')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('FARMER')
  analyze(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    const diary = this.store.get('diaries', id);
    this.assertOwnsPlot(farmer.id, String(diary.plotId));
    if (diary.fruitCountImageUrl)
      throw new BadRequestException('Use the journal analysis workflow');
    const record = this.store.update('diaries', id, {
      aiAnalysisStatus: 'COMPLETED',
      growthStage: body.growthStage,
      diseaseRisk: body.diseaseRisk,
      fruitCount: body.fruitCount,
      model: body.model ?? 'YOLO/CNN',
    });
    if (process.env.HOMEFARM_SPLIT_MODE === 'true')
      emit(this.store, 'farming.recorded.v1', id, {
        collection: 'diaries',
        record,
      });
    return record;
  }

  @Post('iot/readings')
  iot(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, [
      'deviceId',
      'plotId',
      'temperature',
      'soilMoisture',
    ]);
    const record = this.store.create('iotReadings', {
      ...body,
      measuredAt: body.measuredAt ?? new Date().toISOString(),
    });
    if (process.env.HOMEFARM_SPLIT_MODE === 'true')
      emit(this.store, 'farming.recorded.v1', record.id, {
        collection: 'iotReadings',
        record,
      });
    return record;
  }
  @Get('iot/readings')
  @Paginated('farming-diary.iot-readings')
  readings(@Query() query: Record<string, string>) {
    return this.store.list('iotReadings', query);
  }

  @Post('plots/:plotId/yield-forecasts')
  forecast(
    @Param('plotId') plotId: string,
    @Body() body: Record<string, unknown>,
  ) {
    const plot = this.store.get('plots', plotId);
    const diaries = this.store.list('diaries', { plotId });
    const readings = this.store.list('iotReadings', { plotId });
    const predictedYieldKg = Number(
      body.predictedYieldKg ??
        Math.max(5, diaries.length * 4 + readings.length * 0.5),
    );
    return {
      plotId,
      cropType: plot.cropType,
      predictedYieldKg,
      confidence: body.confidence ?? 0.72,
      model: body.model ?? 'XGBoost',
      generatedAt: new Date().toISOString(),
    };
  }
  @Patch('plots/:plotId/status')
  status(
    @Param('plotId') plotId: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.store.update('plots', plotId, body);
  }
}
