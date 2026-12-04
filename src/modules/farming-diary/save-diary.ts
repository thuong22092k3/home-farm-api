import type { PlatformStore } from '../../platform/platform-store.service.js';
import { BadRequestException } from '@nestjs/common';
import { supportsFruitCount, isFruitImage } from './count-diary-fruit.js';
import { emit } from '../../platform/events/domain-events.js';

export function saveDiary(store: PlatformStore, body: Record<string, unknown>) {
  const plot = store.get('plots', String(body.plotId));
  const syncId = body.syncId ?? body.clientEntryId;
  if (typeof syncId === 'string' && syncId.trim()) {
    const previous = store.findOne(
      'diaries',
      (entry) =>
        entry.farmerId === body.farmerId &&
        entry.plotId === plot.id &&
        entry.syncId === syncId,
    );
    if (previous) return previous;
  }
  const growthStage = body.growthStage;
  if (
    growthStage != null &&
    (typeof growthStage !== 'string' ||
      !['GROWING', 'FLOWERING', 'FRUITING', 'NEAR_HARVEST'].includes(
        growthStage,
      ))
  )
    throw new BadRequestException('Invalid growth stage');

  const mediaUrls = Array.isArray(body.mediaUrls)
    ? body.mediaUrls.filter(
        (value): value is string => typeof value === 'string',
      )
    : [];
  const fruitCountImageUrl = body.fruitCountImageUrl;
  if (
    fruitCountImageUrl != null &&
    (!supportsFruitCount(plot.cropType) ||
      !['FRUITING', 'NEAR_HARVEST'].includes(String(growthStage)) ||
      !isFruitImage(fruitCountImageUrl) ||
      !mediaUrls.includes(fruitCountImageUrl))
  )
    throw new BadRequestException(
      'Choose an uploaded fruit image for a supported crop and growth stage',
    );

  const diary = store.create('diaries', {
    plotId: plot.id,
    farmerId: body.farmerId,
    ...(typeof body.orderId === 'string' ? { orderId: body.orderId } : {}),
    activityType: body.activityType,
    title: body.title,
    description: body.description,
    growthStage,
    mediaUrls,
    syncId: syncId ?? null,
    syncStatus: 'SYNCED',
    ...(fruitCountImageUrl
      ? { fruitCountImageUrl, aiAnalysisStatus: 'PENDING' }
      : {}),
    occurredAt: body.occurredAt ?? new Date().toISOString(),
  });
  const customerId =
    typeof plot.customerId === 'string' ? plot.customerId : undefined;
  if (process.env.HOMEFARM_SPLIT_MODE === 'true') {
    emit(store, 'diary.published.v1', diary.id, { diary, customerId });
  } else if (customerId) {
    store.notify(
      customerId,
      'DIARY_UPDATED',
      'Nhật ký cây trồng có cập nhật mới',
      {
        diaryId: diary.id,
        plotId: plot.id,
      },
    );
  }
  return diary;
}
