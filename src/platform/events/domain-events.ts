import type { Entity } from '../domain.js';
import type { PlatformStore } from '../platform-store.service.js';

export type EventPayloads = {
  'payment.succeeded.v1': {
    orderId: string;
    paymentId: string;
    customerId: string;
  };
  'diary.published.v1': { diary: Entity; customerId?: string };
  'farming.recorded.v1': {
    collection: 'diaries' | 'iotReadings';
    record: Entity;
  };
  'fulfillment.completed.v1': {
    orderId: string;
    shipmentId: string;
    customerId: string;
    codCollected: boolean;
  };
};

export type EventType = keyof EventPayloads;
export type DomainEvent = {
  [T in EventType]: {
    eventId: string;
    type: T;
    occurredAt: string;
    correlationId: string;
    payload: EventPayloads[T];
  };
}[EventType];

export function emit<T extends EventType>(
  store: PlatformStore,
  type: T,
  correlationId: string,
  payload: EventPayloads[T],
) {
  return store.create('outbox', {
    type,
    correlationId,
    payload,
    publishedAt: null,
  });
}

export function recordPayment(
  store: PlatformStore,
  order: Entity,
  payment: Entity,
) {
  if (order.status !== 'PENDING_PAYMENT') return false;
  store.update('orders', order.id, {
    status: 'PAID',
    paymentMethod: payment.provider,
    paymentStatus: 'PAID',
    paidAt: payment.succeededAt,
  });
  return true;
}

export function recordFulfillment(
  store: PlatformStore,
  order: Entity,
  completedAt: string,
  codCollected: boolean,
) {
  if (order.status !== 'FULFILLING') return false;
  store.update('orders', order.id, {
    status: 'COMPLETED',
    completedAt,
    ...(codCollected ? { paymentStatus: 'PAID', paidAt: completedAt } : {}),
  });
  const plot = store.get('plots', String(order.plotId));
  const farm = store.get('farms', String(plot.farmId));
  store.create('walletEntries', {
    farmerId: farm.farmerId,
    orderId: order.id,
    amount: Number(order.total) * 0.85,
    type: 'ORDER_REVENUE',
  });
  return true;
}
