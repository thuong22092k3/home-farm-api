import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import type { Entity } from './domain.js';
import type { Collection } from './platform-store.service.js';

type Records = Map<Collection, Entity[]>;

const tables = new Map<Collection, string>([
  ['users', 'users'],
  ['farms', 'farms'],
  ['plots', 'plots'],
  ['plans', 'plans'],
  ['orders', 'orders'],
  ['payments', 'payment_attempts'],
  ['contracts', 'contracts'],
]);

@Injectable()
export class PlatformPostgres implements OnApplicationShutdown {
  private readonly pool = process.env.PLATFORM_POSTGRES_URL
    ? new Pool({
        connectionString: process.env.PLATFORM_POSTGRES_URL,
        connectionTimeoutMillis: 3000,
        max: 5,
      })
    : undefined;

  get enabled() {
    return this.pool !== undefined;
  }

  async ready() {
    if (this.pool)
      await this.pool.query('SELECT id FROM home_farm.orders LIMIT 0');
  }

  async onApplicationShutdown() {
    await this.pool?.end();
  }

  async load(collections: Iterable<Collection>, client: PoolClient) {
    const records: Records = new Map();
    for (const collection of collections) {
      const table = tables.get(collection);
      const result = table
        ? await client.query<{ payload: Entity }>(
            `SELECT payload FROM home_farm.${table} ORDER BY payload->>'createdAt', id`,
          )
        : await client.query<{ payload: Entity }>(
            "SELECT payload FROM home_farm.platform_records WHERE collection = $1 ORDER BY payload->>'createdAt', id",
            [collection],
          );
      records.set(
        collection,
        result.rows.map(({ payload }) => payload),
      );
    }
    return records;
  }

  async save(
    client: PoolClient,
    records: Records,
    before: Records,
    seed = false,
  ) {
    for (const [collection, entries] of records) {
      const previous = new Map(
        before
          .get(collection)
          ?.map((entry) => [entry.id, JSON.stringify(entry)]),
      );
      const table = tables.get(collection);
      for (const entry of entries) {
        const payload = JSON.stringify(entry);
        if (previous.get(entry.id) === payload) continue;
        const action = seed
          ? 'DO NOTHING'
          : 'DO UPDATE SET payload = EXCLUDED.payload';
        if (table) {
          await client.query(
            `INSERT INTO home_farm.${table} (id, payload)
            VALUES ($1, $2) ON CONFLICT (id) ${action}`,
            [entry.id, payload],
          );
        } else {
          await client.query(
            `INSERT INTO home_farm.platform_records (collection, id, payload)
            VALUES ($1, $2, $3) ON CONFLICT (collection, id) ${action}`,
            [collection, entry.id, payload],
          );
        }
      }
    }
  }

  async transaction<T>(operation: (client: PoolClient) => Promise<T>) {
    if (!this.pool) throw new Error('PostgreSQL is not configured');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Serialize the legacy store's read/modify/write cycle across replicas.
      await client.query('SELECT pg_advisory_xact_lock(1739001)');
      const result = await operation(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async user(id: string) {
    const result = await this.pool?.query<{ payload: Entity }>(
      'SELECT payload FROM home_farm.users WHERE id = $1',
      [id],
    );
    return result?.rows[0]?.payload;
  }
}
