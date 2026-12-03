import type { PlatformStore } from '../../platform/platform-store.service.js';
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
  const {
    id: _id,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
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
  return diary;
}
