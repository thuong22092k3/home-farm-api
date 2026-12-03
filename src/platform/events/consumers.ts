import type { Connection } from 'mongoose';
import type { PlatformStore } from '../platform-store.service.js';
import {
  type DomainEvent,
  recordFulfillment,
  recordPayment,
} from './domain-events.js';

export type ConsumerRole = 'core' | 'notification' | 'farming';
export const bindings: Record<ConsumerRole, DomainEvent['type'][]> = {
  core: ['payment.succeeded.v1', 'fulfillment.completed.v1'],
  notification: [
    'payment.succeeded.v1',
    'diary.published.v1',
    'fulfillment.completed.v1',
  ],
  farming: ['diary.published.v1', 'farming.recorded.v1'],
};

export async function consume(
  role: ConsumerRole,
  event: DomainEvent,
  store: PlatformStore,
  mongo?: Connection,
) {
  if (role === 'farming') {
    if (!mongo) throw new Error('Farming MongoDB connection is missing');
    if (
      event.type !== 'diary.published.v1' &&
      event.type !== 'farming.recorded.v1'
    )
      return;
    const reading =
      event.type === 'farming.recorded.v1' &&
      event.payload.collection === 'iotReadings';
    const id =
      event.type === 'diary.published.v1'
        ? event.payload.diary.id
        : event.payload.record.id;
    const record = await store.run(() =>
      store.get(reading ? 'iotReadings' : 'diaries', id),
    );
    await mongo
      .collection(reading ? 'iot_readings' : 'diaries')
      .replaceOne({ id }, record, { upsert: true });
    return;
  }
  await store.run(() => {
    const receiptId = `${role}:${event.eventId}`;
    if (store.findOne('eventReceipts', (receipt) => receipt.id === receiptId))
      return;
    if (role === 'core' && event.type === 'payment.succeeded.v1') {
      const order = store.get('orders', event.payload.orderId);
      const payment = store.get('payments', event.payload.paymentId);
      if (payment.orderId === order.id && payment.status === 'SUCCEEDED')
        recordPayment(store, order, payment);
    }
    if (role === 'core' && event.type === 'fulfillment.completed.v1') {
      const order = store.get('orders', event.payload.orderId);
      if (order.shipmentId === event.payload.shipmentId)
        recordFulfillment(
          store,
          order,
          event.occurredAt,
          event.payload.codCollected,
        );
    }
    if (role === 'notification') {
      if (event.type === 'diary.published.v1' && event.payload.customerId) {
        store.notify(
          event.payload.customerId,
          'DIARY_UPDATED',
          'Nhật ký cây trồng có cập nhật mới',
          {
            diaryId: event.payload.diary.id,
            plotId: event.payload.diary.plotId,
          },
        );
      }
      if (event.type === 'payment.succeeded.v1')
        store.notify(
          event.payload.customerId,
          'PAYMENT_SUCCEEDED',
          'Thanh toán thành công',
          { orderId: event.payload.orderId },
        );
      if (event.type === 'fulfillment.completed.v1')
        store.notify(
          event.payload.customerId,
          'ORDER_COMPLETED',
          'Đơn hàng đã hoàn tất',
          { orderId: event.payload.orderId },
        );
    }
    store.create('eventReceipts', { id: receiptId, eventId: event.eventId });
  });
}
