import type { Entity } from '../domain.js';
import type { PlatformStore } from '../platform-store.service.js';

function diaryLink(diary: Entity) {
  return {
    diaryId: diary.id,
    plotId: diary.plotId,
    ...(diary.orderTreeGroup === true ? { orderId: diary.orderId } : {}),
  };
}

export function notifyDiaryPublished(store: PlatformStore, diary: Entity, customerId: string) {
  const stageTitles: Record<string, string> = {
    FLOWERING: 'Cây đang ra hoa',
    FRUITING: 'Cây đang đậu quả',
    NEAR_HARVEST: 'Cây sắp đến kỳ thu hoạch',
  };
  const stageTitle = stageTitles[String(diary.growthStage)];
  const hasPhotos = Array.isArray(diary.mediaUrls) && diary.mediaUrls.length > 0;
  store.notify(
    customerId,
    stageTitle ? 'DIARY_MILESTONE' : hasPhotos ? 'DIARY_PHOTO' : 'DIARY_UPDATED',
    stageTitle ?? (hasPhotos ? 'Nhà vườn vừa đăng ảnh mới' : 'Nhật ký cây trồng có cập nhật mới'),
    diaryLink(diary),
  );
}

export function notifyFruitCountConfirmed(store: PlatformStore, diary: Entity) {
  const recipient = typeof diary.orderId === 'string'
    ? store.get('orders', diary.orderId).customerId
    : store.get('plots', String(diary.plotId)).customerId;
  if (typeof recipient !== 'string' || store.findOne('notifications', (item) =>
    item.userId === recipient && item.type === 'DIARY_FRUIT_CONFIRMED' &&
    (item.data as { diaryId?: string } | undefined)?.diaryId === diary.id,
  )) return;

  store.notify(recipient, 'DIARY_FRUIT_CONFIRMED', 'Nhà vườn đã xác nhận số quả trong ảnh', diaryLink(diary));
}
