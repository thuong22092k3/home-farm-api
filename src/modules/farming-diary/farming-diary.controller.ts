import { Paginated } from '../../platform/pagination.js';
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { PlatformStore } from '../../platform/platform-store.service.js';

@Controller()
export class FarmingDiaryController {
  constructor(private readonly store: PlatformStore) {}

  @Post('diaries')
  create(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, ['farmerId', 'plotId', 'activityType']);
    const plot = this.store.get('plots', String(body.plotId));
    const diary = this.store.create('diaries', {
      ...body,
      mediaUrls: body.mediaUrls ?? [],
      syncId: body.syncId ?? null,
      syncStatus: 'SYNCED',
      aiAnalysisStatus: 'PENDING',
      occurredAt: body.occurredAt ?? new Date().toISOString(),
    });
    if (typeof plot.customerId === 'string')
      this.store.notify(
        plot.customerId,
        'DIARY_UPDATED',
        'Nhật ký cây trồng có cập nhật mới',
        { diaryId: diary.id, plotId: plot.id },
      );
    return diary;
  }
  @Post('diaries/sync')
  sync(@Body() body: { entries?: Record<string, unknown>[] }) {
    return (body.entries ?? []).map((entry) => this.create(entry));
  }
  @Get('diaries')
  @Paginated('farming-diary.diaries')
  list(@Query() query: Record<string, string>) {
    return this.store.list('diaries', query);
  }
  @Get('plots/:plotId/timeline')
  timeline(@Param('plotId') plotId: string) {
    return {
      plot: this.store.get('plots', plotId),
      diaries: this.store.list('diaries', { plotId }),
      iotReadings: this.store.list('iotReadings', { plotId }),
    };
  }
  @Post('diaries/:id/ai-analysis')
  analyze(@Param('id') id: string, @Body() body: Record<string, unknown>) {
    return this.store.update('diaries', id, {
      aiAnalysisStatus: 'COMPLETED',
      growthStage: body.growthStage,
      diseaseRisk: body.diseaseRisk,
      fruitCount: body.fruitCount,
      model: body.model ?? 'YOLO/CNN',
    });
  }

  @Post('iot/readings')
  iot(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, [
      'deviceId',
      'plotId',
      'temperature',
      'soilMoisture',
    ]);
    return this.store.create('iotReadings', {
      ...body,
      measuredAt: body.measuredAt ?? new Date().toISOString(),
    });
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
