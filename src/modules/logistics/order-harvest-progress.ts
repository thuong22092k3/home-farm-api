import type { Entity } from '../../platform/domain.js';
import type { PlatformStore } from '../../platform/platform-store.service.js';

export function withHarvestProgress(store: PlatformStore, order: Entity) {
  if (!order.harvestId) return order;
  const harvest = store.findOne(
    'harvests',
    (item) => item.id === order.harvestId && item.orderId === order.id,
  );
  return harvest ? { ...order, handedOverAt: harvest.handedOverAt } : order;
}
