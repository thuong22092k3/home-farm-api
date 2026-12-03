import { Logger } from '@nestjs/common';
import {
  connect,
  type ChannelModel,
  type ConfirmChannel,
  type ConsumeMessage,
} from 'amqplib';
import { createConnection, type Connection } from 'mongoose';
import type { PlatformStore } from '../platform-store.service.js';
import { bindings, consume, type ConsumerRole } from './consumers.js';
import type { DomainEvent } from './domain-events.js';

const exchange = 'homefarm.events';
const deadExchange = 'homefarm.dead';
const logger = new Logger('RabbitWorker');
const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function declare(channel: ConfirmChannel) {
  await channel.assertExchange(exchange, 'topic', { durable: true });
  await channel.assertExchange(deadExchange, 'direct', { durable: true });
  for (const [role, types] of Object.entries(bindings)) {
    const queue = `homefarm.${role}`;
    await channel.assertQueue(`${queue}.dead`, { durable: true });
    await channel.bindQueue(`${queue}.dead`, deadExchange, queue);
    await channel.assertQueue(queue, {
      durable: true,
      deadLetterExchange: deadExchange,
      deadLetterRoutingKey: queue,
    });
    for (const type of types) await channel.bindQueue(queue, exchange, type);
  }
}

async function dispatch(
  channel: ConfirmChannel,
  role: ConsumerRole,
  store: PlatformStore,
  message: ConsumeMessage,
  mongo?: Connection,
) {
  const queue = `homefarm.${role}`;
  let event: DomainEvent;
  try {
    event = JSON.parse(message.content.toString()) as DomainEvent;
    if (
      !event.eventId ||
      !bindings[role].includes(event.type) ||
      !event.payload
    )
      throw new Error('Invalid event');
  } catch {
    channel.reject(message, false);
    return;
  }
  try {
    await consume(role, event, store, mongo);
    channel.ack(message);
  } catch (error) {
    logger.warn(
      `${role} failed event ${event.eventId}: ${error instanceof Error ? error.name : 'Error'}`,
    );
    const retries = Number(
      message.properties.headers?.['x-homefarm-retry'] ?? 0,
    );
    if (retries >= 3) {
      channel.reject(message, false);
      return;
    }
    await delay(250 * (retries + 1));
    channel.sendToQueue(queue, message.content, {
      persistent: true,
      messageId: event.eventId,
      headers: { 'x-homefarm-retry': retries + 1 },
    });
    await channel.waitForConfirms();
    channel.ack(message);
  }
}

async function flush(channel: ConfirmChannel, store: PlatformStore) {
  const pending = await store.run(() =>
    store
      .list('outbox')
      .filter((item) => !item.publishedAt)
      .slice(0, 40),
  );
  if (!pending.length) return;
  for (const row of pending) {
    const event = {
      eventId: row.id,
      type: row.type,
      occurredAt: row.createdAt,
      correlationId: row.correlationId,
      payload: row.payload,
    };
    channel.publish(
      exchange,
      String(row.type),
      Buffer.from(JSON.stringify(event)),
      {
        persistent: true,
        contentType: 'application/json',
        messageId: row.id,
      },
    );
  }
  await channel.waitForConfirms();
  await store.run(() => {
    for (const row of pending)
      store.update('outbox', row.id, { publishedAt: new Date().toISOString() });
  });
}

export function startRabbitWorker(role: ConsumerRole, store: PlatformStore) {
  const url = process.env.RABBITMQ_URL;
  if (!url) throw new Error('RABBITMQ_URL is required in split mode');
  let stopping = false;
  let connection: ChannelModel | undefined;
  let mongo: Connection | undefined;
  const run = async () => {
    while (!stopping) {
      try {
        if (role === 'farming' && !mongo) {
          const mongoUrl = process.env.FARMING_MONGO_URL;
          if (!mongoUrl)
            throw new Error('FARMING_MONGO_URL is required in split mode');
          const candidate = createConnection(mongoUrl, {
            serverSelectionTimeoutMS: 3000,
          });
          try {
            await candidate.asPromise();
            await candidate
              .collection('diaries')
              .createIndex({ id: 1 }, { unique: true });
            await candidate
              .collection('iot_readings')
              .createIndex({ id: 1 }, { unique: true });
            mongo = candidate;
          } catch (error) {
            await candidate.close();
            throw error;
          }
        }
        connection = await connect(url);
        connection.on('error', () => undefined);
        let closed = false;
        connection.once('close', () => {
          closed = true;
        });
        const channel = await connection.createConfirmChannel();
        channel.on('error', () => undefined);
        channel.once('close', () => {
          closed = true;
        });
        await declare(channel);
        await channel.prefetch(1);
        await channel.consume(`homefarm.${role}`, (message) => {
          if (!message) return;
          void dispatch(channel, role, store, message, mongo).catch(() => {
            void channel.close().catch(() => undefined);
          });
        });
        logger.log(`Consuming homefarm.${role}`);
        while (!closed && !stopping) {
          if (role === 'core') await flush(channel, store);
          await delay(role === 'core' ? 500 : 1000);
        }
      } catch (error) {
        if (!stopping)
          logger.warn(
            `${role} reconnecting: ${error instanceof Error ? error.name : 'Error'}`,
          );
      } finally {
        await connection?.close().catch(() => undefined);
        connection = undefined;
      }
      if (!stopping) await delay(1000);
    }
  };
  const worker = run();
  return async () => {
    stopping = true;
    await worker;
    await mongo?.close();
  };
}
