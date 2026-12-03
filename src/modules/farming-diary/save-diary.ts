import type { PlatformStore } from '../../platform/platform-store.service.js';
import { countDiaryFruit } from './count-diary-fruit.js';
import { emit } from '../../platform/events/domain-events.js';

export async function saveDiary(store: PlatformStore, body: Record<string, unknown>) {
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
  const {
    id: _id,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    fruitCount: _fruitCount,
    fruitCountImageUrl: _fruitCountImageUrl,
    ...fields
  } = body;
  const diary = store.create('diaries', {
    ...fields,
    mediaUrls: body.mediaUrls ?? [],
    syncId: syncId ?? null,
    syncStatus: 'SYNCED',
    aiAnalysisStatus: 'PENDING',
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
  const analysis = await countDiaryFruit(diary.mediaUrls, plot.cropType);
  if (!analysis) return diary;
  const record = store.update('diaries', diary.id, analysis);
  if (process.env.HOMEFARM_SPLIT_MODE === 'true') {
    emit(store, 'farming.recorded.v1', record.id, { collection: 'diaries', record });
  }
  return record;
}
