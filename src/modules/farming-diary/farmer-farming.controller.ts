import { matchesListSearch } from '../../platform/list-search.js';
import { notifyFruitCountConfirmed } from '../../platform/events/diary-notification.js';
import { isFruitImage, supportsFruitCount } from './count-diary-fruit.js';
import { createMediaUpload } from './public-media.js';
import { ManualPlatformTransaction } from '../../platform/platform-persistence.interceptor.js';
import { claimFruitAnalysis, finishFruitAnalysis, updateDiaryAnalysis } from './fruit-count-worker.js';
import { saveDiary } from './save-diary.js';
import { Paginated } from '../../platform/pagination.js';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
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
import { type Entity, orderJournalPlotId } from '../../platform/domain.js';
import { PlatformStore } from '../../platform/platform-store.service.js';

import { FarmerScope } from '../farmer/farmer-scope.js';

@Controller('farmer')
@UseGuards(PortalAuthGuard, RolesGuard)
@Roles('FARMER')
export class FarmerFarmingController extends FarmerScope {
  constructor(store: PlatformStore) {
    super(store);
  }

  @Post('media/upload')
  uploadMedia(@Body() body: Record<string, unknown>) {
    return createMediaUpload(body.contentType, body.size);
  }

  @Post('ai/:diaryId/run')
  @ManualPlatformTransaction()
  async runAi(@Param('diaryId') id: string, @CurrentUser() farmer: Entity) {
    const job = await this.store.run(() => {
      const diary = this.journalDetail(id, farmer);
      if (!isFruitImage(diary.fruitCountImageUrl))
        throw new BadRequestException('Ảnh chưa hỗ trợ đếm quả.');
      const expired = diary.aiAnalysisStatus === 'PROCESSING' &&
        Number(diary.analysisLeaseUntil) <= Date.now();
      if (diary.aiAnalysisStatus !== 'PENDING' && !expired)
        throw new ConflictException('Nhật ký chưa sẵn sàng để dự đoán.');
      return claimFruitAnalysis(this.store, id, diary.fruitCountImageUrl);
    }, ['diaries', 'plots', 'farms']);
    return finishFruitAnalysis(this.store, job);
  }

  @Get('journal')
  @Paginated('farmer-portal.journal')
  journal(
    @CurrentUser() farmer: Entity,
    @Query() query: Record<string, string>,
  ) {
    const { plotId, orderId, q, syncStatus, ...filters } = query;
    const plots = new Map(this.farmerPlots(farmer.id).map((plot) => [plot.id, plot]));
    return this.store.list('diaries', { ...filters, farmerId: farmer.id })
      .filter((diary) => diary.farmerId === farmer.id &&
        (!plotId || diary.plotId === plotId) && (!orderId || diary.orderId === orderId) &&
        (!syncStatus || diary.syncStatus === syncStatus))
      .map((diary): Entity => {
        const plot = plots.get(String(diary.plotId));
        return { ...diary, plotName: plot?.name ?? plot?.cropType };
      })
      .filter((diary) => matchesListSearch(q, diary.id, diary.description, diary.plotName, diary.orderId));
  }

  @Post('journal')
  createJournal(
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    this.store.requireFields(body, ['plotId', 'activityType', 'orderId']);
    this.assertOwnsPlot(farmer.id, String(body.plotId));
    if (typeof body.orderId !== 'string')
      throw new BadRequestException('Chọn đơn nhận nuôi trước khi tạo nhật ký.');
    const order = this.store.get('orders', body.orderId);
    const orderPlots = Array.isArray(order.adoptedTreeIds)
      ? order.adoptedTreeIds
      : [];
    const treeSelected = orderPlots.includes(String(body.plotId));
    if (
      (orderJournalPlotId(order) !== body.plotId && !treeSelected) ||
      ![
        'CONFIRMED',
        'GROWING',
        'READY_TO_HARVEST',
        'HARVESTED',
        'FULFILLING',
        'SHIPPING',
        'COMPLETED',
      ].includes(String(order.status))
    )
      throw new BadRequestException(
        'Nhật ký phải thuộc lô hoặc cây trong đơn nhận nuôi đã xác nhận.',
      );
    if (body.orderTreeGroup !== undefined && typeof body.orderTreeGroup !== 'boolean')
      throw new BadRequestException('Phạm vi nhật ký của đơn không hợp lệ.');
    if (body.orderTreeGroup === true && order.adoptionKind !== 'TREE_GROUP')
      throw new BadRequestException('Chỉ đơn nhóm cây mới có thể ghi nhật ký cho cả đơn.');
    if (body.orderTreeGroup === true && treeSelected)
      throw new BadRequestException('Nhật ký cho cả đơn nhóm cây phải chọn phạm vi toàn đơn.');
    if (order.adoptionKind === 'TREE_GROUP' && !treeSelected && body.orderTreeGroup !== true)
      throw new BadRequestException('Chọn phạm vi cả đơn hoặc một cây trong nhóm cây.');
    return saveDiary(this.store, { ...body, farmerId: farmer.id });
  }

  @Post('journal/sync')
  async syncJournal(
    @Body() body: { entries?: Record<string, unknown>[] },
    @CurrentUser() farmer: Entity,
  ) {
    const records = [];
    for (const entry of body.entries ?? [])
      records.push(await this.createJournal(entry, farmer));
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
  ai(@CurrentUser() farmer: Entity, @Query() query: Record<string, string>) {
    const plots = new Map(this.farmerPlots(farmer.id).map((item) => [item.id, item]));
    return this.store
      .list('diaries')
      .filter(
        (item) =>
          plots.has(String(item.plotId)) &&
          typeof item.fruitCountImageUrl === 'string' &&
          (!query.aiAnalysisStatus || item.aiAnalysisStatus === query.aiAnalysisStatus) &&
          matchesListSearch(query.q, item.id, item.orderId, item.description, plots.get(String(item.plotId))?.name),
      )
      .map((item) => ({ ...item, plotName: plots.get(String(item.plotId))?.name }));
  }

  @Get('journal/:id')
  journalDetail(@Param('id') id: string, @CurrentUser() farmer: Entity) {
    const diary = this.store.get('diaries', id);
    this.assertOwnsPlot(farmer.id, String(diary.plotId));
    return diary;
  }

  @Patch('journal/:id')
  editJournal(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    this.journalDetail(id, farmer);
    const description =
      typeof body.description === 'string' ? body.description.trim() : '';
    if (!description || description.length > 2000)
      throw new BadRequestException(
        'Enter a diary description of 1–2000 characters',
      );
    return updateDiaryAnalysis(this.store, id, { description });
  }

  @Post('ai/:diaryId/retry')
  retryAi(
    @Param('diaryId') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    const diary = this.journalDetail(id, farmer);
    const plot = this.store.get('plots', String(diary.plotId));
    const sampleCrop = typeof diary.fruitSampleTreeId === 'string'
      ? this.store.get('plots', diary.fruitSampleTreeId).cropType
      : plot.cropType;
    const image = body.imageUrl ?? diary.fruitCountImageUrl;
    if (
      !supportsFruitCount(sampleCrop) ||
      !isFruitImage(image) ||
      !['FRUITING', 'NEAR_HARVEST'].includes(String(diary.growthStage))
    )
      throw new BadRequestException('Choose a supported image for this diary');
    if (
      diary.aiAnalysisStatus !== 'FAILED' &&
      diary.aiAnalysisStatus !== 'COMPLETED'
    )
      throw new ConflictException('Analysis is not ready for retry');
    const mediaUrls: unknown[] = Array.isArray(diary.mediaUrls)
      ? diary.mediaUrls
      : [];
    const history = Array.isArray(diary.fruitAnalysisHistory)
      ? diary.fruitAnalysisHistory.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
      : [];
    const currentRunId = typeof diary.fruitAnalysisId === 'string'
      ? diary.fruitAnalysisId
      : `legacy-${String(diary.updatedAt ?? diary.createdAt ?? Date.now())}`;
    if (typeof diary.fruitCountImageUrl === 'string' && !history.some((item) => item.id === currentRunId)) {
      history.push({
        id: currentRunId,
        imageUrl: diary.fruitCountImageUrl,
        status: String(diary.aiAnalysisStatus ?? 'FAILED'),
        startedAt: String(diary.updatedAt ?? diary.createdAt ?? new Date().toISOString()),
        fruitCount: typeof diary.fruitCount === 'number' ? diary.fruitCount : null,
        confirmedFruitCount: typeof diary.confirmedFruitCount === 'number' ? diary.confirmedFruitCount : null,
        annotatedImageUrl: typeof diary.annotatedImageUrl === 'string' ? diary.annotatedImageUrl : null,
        annotatedImageStatus: typeof diary.annotatedImageStatus === 'string' ? diary.annotatedImageStatus : null,
        farmerValidation: typeof diary.farmerValidation === 'string' ? diary.farmerValidation : null,
        validatedAt: typeof diary.validatedAt === 'string' ? diary.validatedAt : null,
      });
    }
    return updateDiaryAnalysis(this.store, id, {
      fruitAnalysisHistory: history,
      mediaUrls: [...new Set([...mediaUrls, image])],
      fruitCountImageUrl: image,
      aiAnalysisStatus: 'PENDING',
      fruitCount: null,
      confirmedFruitCount: null,
      fruitAnalysisId: null,
      annotatedImageUrl: null,
      annotatedImageStatus: null,
      validatedAt: null,
      farmerValidation: null,
      analysisClaim: null,
      analysisLeaseUntil: null,
    });
  }

  @Post('ai/:diaryId/confirm')
  confirmAi(
    @Param('diaryId') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    return this.store.run(() => {
      const diary = this.journalDetail(id, farmer);
      if (
        diary.aiAnalysisStatus !== 'COMPLETED' &&
        diary.aiAnalysisStatus !== 'FAILED'
      )
        throw new ConflictException('Analysis is still in progress');
      if (typeof diary.fruitCountImageUrl !== 'string')
        throw new BadRequestException('This diary has no selected image');
      if (
        body.imageUrl !== diary.fruitCountImageUrl ||
        body.fruitCount !== (diary.fruitCount ?? null)
      )
        throw new ConflictException(
          'The analysis changed. Reload the diary and try again.',
        );
      const count = body.confirmedFruitCount;
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 || count > 100_000)
        throw new BadRequestException('Count must be a non-negative integer');
      if (diary.confirmedFruitCount === count) return diary;
      const history = Array.isArray(diary.fruitAnalysisHistory)
        ? diary.fruitAnalysisHistory.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
        : [];
      const validation = count === diary.fruitCount ? 'CONFIRMED' : 'CORRECTED';
      const validatedAt = new Date().toISOString();
      const updated = updateDiaryAnalysis(this.store, id, {
        confirmedFruitCount: count,
        farmerValidation: validation,
        validatedAt,
        fruitAnalysisHistory: history.map((item) => item.id === diary.fruitAnalysisId
          ? { ...item, confirmedFruitCount: count, farmerValidation: validation, validatedAt }
          : item),
      });
      notifyFruitCountConfirmed(this.store, updated);
      return updated;
    });
  }
}
