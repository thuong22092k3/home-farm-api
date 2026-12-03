import { emit } from '../../platform/events/domain-events.js';
import { saveDiary } from './save-diary.js';
import { Paginated } from '../../platform/pagination.js';
import {
  Body,
  Controller,
  Get,
  Param,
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

import { FarmerScope } from '../farmer/farmer-scope.js';

@Controller('farmer')
@UseGuards(PortalAuthGuard, RolesGuard)
@Roles('FARMER')
export class FarmerFarmingController extends FarmerScope {
  constructor(store: PlatformStore) {
    super(store);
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
    return saveDiary(this.store, { ...body, farmerId: farmer.id });
  }

  @Post('journal/sync')
  async syncJournal(
    @Body() body: { entries?: Record<string, unknown>[] },
    @CurrentUser() farmer: Entity,
  ) {
    const records = [];
    for (const entry of body.entries ?? []) records.push(await this.createJournal(entry, farmer));
    return records;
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
    const record = this.store.update('diaries', diaryId, {
      farmerValidation: body.decision,
      farmerNote: body.note,
      validatedAt: new Date().toISOString(),
    });
    if (process.env.HOMEFARM_SPLIT_MODE === 'true')
      emit(this.store, 'farming.recorded.v1', diaryId, {
        collection: 'diaries',
        record,
      });
    return record;
  }
}
