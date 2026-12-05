import { BadRequestException } from '@nestjs/common';
import type { Entity } from '../../platform/domain.js';
import type { PlatformStore } from '../../platform/platform-store.service.js';

export function createShipment(
  store: PlatformStore,
  order: Entity,
  body: Record<string, unknown>,
) {
  if (order.refundBlockingPaymentId || order.status === 'REFUNDED')
    throw new BadRequestException('Đơn đang hoàn tiền hoặc đã được hoàn tiền.');
  const harvest = store.get('harvests', String(order.harvestId));
  if (harvest.status !== 'QA_PASSED')
    throw new BadRequestException('Harvest must pass QA before fulfillment');
  const status =
    body.method === 'FARM_PICKUP' ? 'PICKUP_SCHEDULED' : 'READY_FOR_CARRIER';
  const shipment = store.create('shipments', {
    ...body,
    customerId: order.customerId,
    status,
    coldChain: body.method === 'HOME_DELIVERY',
  });
  store.update('orders', order.id, {
    status: 'FULFILLING',
    shipmentId: shipment.id,
  });
  return shipment;
}
