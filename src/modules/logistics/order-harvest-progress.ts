import type { Entity } from '../../platform/domain.js';
import type { PlatformStore } from '../../platform/platform-store.service.js';

export function withHarvestProgress(store: PlatformStore, order: Entity) {
  if (!order.harvestId) return order;
  const harvest = store.findOne(
    'harvests',
    (item) => item.id === order.harvestId && item.orderId === order.id,
  );
  return harvest ? {
    ...order, handedOverAt: harvest.handedOverAt,
    harvestActual: {
      yieldKg: harvest.actualYieldKg,
      fruitCount: harvest.actualFruitCount,
      batchCount: Array.isArray(harvest.batches) ? harvest.batches.length : 1,
      ...(Array.isArray(harvest.imageUrls) ? {
        imageUrls: harvest.imageUrls.filter((url) =>
          typeof url === 'string' && /^https?:\/\//i.test(url) && URL.canParse(url)),
      } : {}),
      finalized: harvest.status !== 'IN_PROGRESS',
    },
  } : order;
}
