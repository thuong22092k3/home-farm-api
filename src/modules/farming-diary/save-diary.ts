import { notifyDiaryPublished } from '../../platform/events/diary-notification.js';
import type { PlatformStore } from '../../platform/platform-store.service.js';
import { BadRequestException } from '@nestjs/common';
import { supportsFruitCount, isFruitImage } from './count-diary-fruit.js';
import { emit } from '../../platform/events/domain-events.js';
import type { Entity } from '../../platform/domain.js';

type FruitObservation = { treeId: string; count: number };

export function fruitObservationSummary(entry: Entity) {
  if (typeof entry.fruitSampleTotal !== 'number' || entry.fruitSampleTotal < 1) return;
  const observations = (entry.fruitObservations ?? []) as FruitObservation[];
  const confirmed = [...observations];
  if (typeof entry.fruitSampleTreeId === 'string' && typeof entry.confirmedFruitCount === 'number')
    confirmed.push({ treeId: entry.fruitSampleTreeId, count: entry.confirmedFruitCount });
  if (!confirmed.length) return;
  const observedFruitCount = confirmed.reduce((sum, sample) => sum + sample.count, 0);
  const sampledTreeCount = confirmed.length;
  return {
    ...(entry.orderTreeGroup === true ? { scope: 'TREE_GROUP' } : {}),
    observedFruitCount,
    sampledTreeCount,
    totalTreeCount: entry.fruitSampleTotal,
    ...(entry.representativeSample === true && sampledTreeCount >= 3 && sampledTreeCount < entry.fruitSampleTotal
      ? { estimatedLotFruitCount: Math.round(observedFruitCount * entry.fruitSampleTotal / sampledTreeCount) }
      : {}),
  };
}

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
  const order = typeof body.orderId === 'string' ? store.get('orders', body.orderId) : undefined;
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
  const sampleCrop = typeof body.fruitSampleTreeId === 'string'
    ? store.findOne('plots', (tree) => tree.id === body.fruitSampleTreeId && tree.farmId === plot.farmId)?.cropType
    : plot.cropType;
  if (
    fruitCountImageUrl != null &&
    (!supportsFruitCount(sampleCrop) ||
      !['FRUITING', 'NEAR_HARVEST'].includes(String(growthStage)) ||
      !isFruitImage(fruitCountImageUrl) ||
      !mediaUrls.includes(fruitCountImageUrl))
  )
    throw new BadRequestException(
      'Choose an uploaded fruit image for a supported crop and growth stage',
    );
  const observationFields = plot.kind === 'LOT'
    ? lotObservationFields(store, plot, body)
    : {};

  const diary = store.create('diaries', {
    plotId: plot.id,
    farmerId: body.farmerId,
    ...(typeof body.orderId === 'string' ? { orderId: body.orderId } : {}),
    ...(order?.adoptionKind === 'TREE_GROUP' && body.orderTreeGroup === true
      ? { orderTreeGroup: true }
      : {}),
    activityType: body.activityType,
    title: body.title,
    description: body.description,
    growthStage,
    ...observationFields,
    mediaUrls,
    syncId: syncId ?? null,
    syncStatus: 'SYNCED',
    ...(fruitCountImageUrl
      ? { fruitCountImageUrl, aiAnalysisStatus: 'PENDING' }
      : {}),
    occurredAt: body.occurredAt ?? new Date().toISOString(),
  });
  const customerId = typeof order?.customerId === 'string' ? order.customerId :
    typeof plot.customerId === 'string' ? plot.customerId : undefined;
  if (process.env.HOMEFARM_SPLIT_MODE === 'true') {
    emit(store, 'diary.published.v1', diary.id, { diary, customerId });
  } else if (customerId) {
    notifyDiaryPublished(store, diary, customerId);
  }
  return diary;
}

function lotObservationFields(store: PlatformStore, plot: Entity, body: Record<string, unknown>) {
  const manual = body.fruitObservations ?? [];
  const aiTree = body.fruitSampleTreeId;
  if (!Array.isArray(manual) || manual.length > 1000)
    throw new BadRequestException('Danh sách cây quan sát không hợp lệ.');
  if (!manual.length && !body.fruitCountImageUrl && aiTree == null) return {};
  if (!['FRUITING', 'NEAR_HARVEST'].includes(String(body.growthStage)))
    throw new BadRequestException('Chỉ ghi nhận số trái ở giai đoạn đậu trái hoặc gần thu hoạch.');
  const order = typeof body.orderId === 'string' ? store.get('orders', body.orderId) : undefined;
  const trees = store.list('plots', { parentPlotId: plot.id }).filter((tree) =>
    tree.farmId === plot.farmId && ['AVAILABLE', 'RESERVED', 'ADOPTED', 'GROWING', 'HARVESTED'].includes(String(tree.status)));
  const allowed = new Set(Array.isArray(order?.adoptedTreeIds) ? order.adoptedTreeIds : trees.map(({ id }) => id));
  const used = new Set<string>();
  const observations = manual.map((sample: Partial<FruitObservation> | null) => {
    const treeId = sample?.treeId;
    const count = sample?.count;
    if (typeof treeId !== 'string' || !allowed.has(treeId) || used.has(treeId) ||
        typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 || count > 100_000)
      throw new BadRequestException('Mỗi cây trong lô cần một số đếm hợp lệ, không trùng cây.');
    used.add(treeId);
    return { treeId, count };
  });
  if (body.fruitCountImageUrl || aiTree != null) {
    if (!body.fruitCountImageUrl || typeof aiTree !== 'string' || !allowed.has(aiTree) || used.has(aiTree))
      throw new BadRequestException('Chọn đúng một cây trong lô cho ảnh AI và không nhập lặp số của cây đó.');
  }
  return {
    fruitObservations: observations,
    fruitSampleTotal: allowed.size,
    representativeSample: body.representativeSample === true &&
      (!Array.isArray(order?.adoptionLotIds) || order.adoptionLotIds.length < 2),
    ...(typeof aiTree === 'string' ? { fruitSampleTreeId: aiTree } : {}),
  };
}
