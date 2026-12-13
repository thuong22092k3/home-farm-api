import type { Entity } from '../domain.js';
import type { PlatformStore } from '../platform-store.service.js';

export const PLATFORM_FEE_PERCENT = 18;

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
  const total = Number(order.total);
  const platformFee = Math.round(total * PLATFORM_FEE_PERCENT / 100);
  const plot = store.get('plots', String(order.plotId));
  const farm = store.get('farms', String(plot.farmId));
  store.update('orders', order.id, {
    status: 'COMPLETED',
    completedAt,
    ...(codCollected ? { paymentStatus: 'PAID', paidAt: completedAt } : {}),
  });
  store.create('walletEntries', {
    farmerId: farm.farmerId,
    orderId: order.id,
    amount: total - platformFee,
    type: 'ORDER_REVENUE',
  });
  store.create('walletEntries', {
    farmerId: farm.farmerId,
    orderId: order.id,
    amount: platformFee,
    type: 'PLATFORM_FEE',
  });
  return true;
}

export function farmerWalletBalance(entries: Entity[]) {
  // Platform fees are shown for reconciliation. ORDER_REVENUE is already net.
  return entries.reduce((balance, entry) =>
    entry.type === 'PLATFORM_FEE' ? balance : balance + Number(entry.amount), 0);
}
