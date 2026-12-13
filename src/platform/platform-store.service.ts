import { demoFarms, demoPlots } from './demo-orchards.js';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import { PlatformPostgres } from './platform-postgres.service.js';
import { randomUUID } from 'node:crypto';
import { hashPassword } from './auth/credentials.js';
import { paginationKeys } from './pagination.js';
import { ADMIN_PERMISSIONS, Entity, now, orderInventoryPlotIds } from './domain.js';
import { PLATFORM_FEE_PERCENT } from './events/domain-events.js';

const PLATFORM_SETTINGS_ID = 'platform-settings';
const platformSettingsDefaults = {
  platformFeePercent: PLATFORM_FEE_PERCENT,
  payoutCycle: 'WEEKLY',
  diaryUpdatesPerWeek: 3,
  iotTemperatureMax: 35,
  iotSoilMoistureMin: 35,
};

export type Collection =
  | 'users'
  | 'farms'
  | 'plots'
  | 'plans'
  | 'liveStreams'
  | 'orders'
  | 'payments'
  | 'contracts'
  | 'diaries'
  | 'iotReadings'
  | 'interactions'
  | 'messages'
  | 'notifications'
  | 'qualityChecks'
  | 'shipments'
  | 'walletEntries'
  | 'payouts'
  | 'reviews'
  | 'marketListings'
  | 'harvests'
  | 'partners'
  | 'approvals'
  | 'supportTickets'
  | 'campaigns'
  | 'settings'
  | 'auditLogs'
  | 'certifications'
  | 'outbox'
  | 'eventReceipts'
  | 'authSessions';

@Injectable()
export class PlatformStore {
  private readonly data = new Map<Collection, Entity[]>();

  private readonly requestData = new AsyncLocalStorage<
    Map<Collection, Entity[]>
  >();

  constructor(
    private readonly postgres: PlatformPostgres = new PlatformPostgres(),
  ) {
    const timestamp = now();
    const base = (id: string, values: Record<string, unknown>): Entity => ({
      id,
      createdAt: timestamp,
      updatedAt: timestamp,
      ...values,
    });
    this.data.set('users', [
      base('user-customer', {
        name: 'Khách hàng mẫu',
        email: 'customer@homefarm.vn',
        password: '123456',
        role: 'CUSTOMER',
        status: 'ACTIVE',
      }),
      base('user-farmer', {
        name: 'Nông dân mẫu',
        email: 'farmer@homefarm.vn',
        password: '123456',
        role: 'FARMER',
        status: 'ACTIVE',
      }),
      base('user-admin', {
        name: 'Quản trị viên mẫu',
        email: 'admin@homefarm.vn',
        password: '123456',
        role: 'ADMIN',
        status: 'ACTIVE',
        permissions: ADMIN_PERMISSIONS,
        createdBy: 'user-super-admin',
      }),
      base('user-super-admin', {
        name: 'Super Admin',
        email: 'superadmin@homefarm.vn',
        password: '123456',
        role: 'SUPER_ADMIN',
        status: 'ACTIVE',
        permissions: [...ADMIN_PERMISSIONS, 'ADMINS_MANAGE'],
      }),
    ]);
    this.data.set('farms', [
      base('farm-lamdong', {
        name: 'Vườn xanh Lâm Đồng',
        region: 'Lâm Đồng',
        certifications: ['VietGAP'],
        farmerId: 'user-farmer',
        latitude: 11.9404,
        longitude: 108.4583,
      }),
      ...demoFarms.map((farm) => base(farm.id, farm)),
    ]);
    this.data.set('plots', [
      base('plot-tomato-01', {
        farmId: 'farm-lamdong',
        cropType: 'Cà chua',
        season: 'Đông Xuân',
        price: 2400000,
        status: 'AVAILABLE',
        expectedHarvestAt: '2027-02-20',
      }),
      base('plot-strawberry-01', {
        farmId: 'farm-lamdong',
        cropType: 'Dâu tây',
        season: 'Đông Xuân',
        price: 3600000,
        status: 'AVAILABLE',
        expectedHarvestAt: '2027-01-30',
      }),
      ...demoPlots.map((plot) => base(plot.id, plot)),
    ]);
    this.data.set('plans', [
      base('plan-seasonal', {
        name: 'Thuê theo vụ',
        type: 'SEASONAL',
        durationMonths: 3,
        priceMultiplier: 1,
      }),
      base('plan-guaranteed', {
        name: 'Nhận cam kết',
        type: 'GUARANTEED',
        durationMonths: 6,
        priceMultiplier: 1.25,
        minimumYieldKg: 20,
      }),
      base('plan-gift', {
        name: 'Gói tặng quà',
        type: 'GIFT',
        durationMonths: 3,
        priceMultiplier: 1.15,
        includesCertificate: true,
      }),
      base('plan-experience', {
        name: 'Trải nghiệm vườn',
        type: 'EXPERIENCE',
        durationMonths: 3,
        priceMultiplier: 1.2,
        includesFarmVisit: true,
      }),
    ]);
    this.data.set('partners', [
      base('partner-lamdong', {
        name: 'Vườn xanh Lâm Đồng',
        type: 'FARM',
        ownerId: 'user-farmer',
        region: 'Lâm Đồng',
        status: 'ACTIVE',
        certifications: ['VietGAP'],
      }),
    ]);
    this.data.set('settings', [
      base(PLATFORM_SETTINGS_ID, platformSettingsDefaults),
    ]);
    for (const name of [
      'liveStreams',
      'orders',
      'payments',
      'contracts',
      'diaries',
      'iotReadings',
      'interactions',
      'messages',
      'notifications',
      'qualityChecks',
      'shipments',
      'walletEntries',
      'payouts',
      'reviews',
      'marketListings',
      'harvests',
      'approvals',
      'supportTickets',
      'campaigns',
      'auditLogs',
      'certifications',
      'outbox',
      'eventReceipts',
      'authSessions',
    ] as Collection[]) {
      this.data.set(name, []);
    }
  }

  async run<T>(operation: () => T | Promise<T>, collections?: Collection[]) {
    if (!this.postgres.enabled || this.requestData.getStore())
      return operation();
    return this.postgres.transaction(async (client) => {
      const records = await this.postgres.load(collections ?? this.data.keys(), client);
      const before = structuredClone(records);
      return this.requestData.run(records, async () => {
        const result = await operation();
        await this.postgres.save(client, records, before);
        return result;
      });
    });
  }

  async seedDemo() {
    const records = new Map(this.data);
    const users = await Promise.all(
      (records.get('users') ?? []).map(async (user) => ({
        ...user,
        password: typeof user.password === 'string' && !user.password.startsWith('scrypt$')
          ? await hashPassword(user.password)
          : user.password,
      })),
    );
    records.set('users', users);
    await this.postgres.transaction((client) =>
      this.postgres.save(client, records, new Map(), true),
    );
  }

  async seedCatalog() {
    const collections = ['farms', 'plots', 'plans', 'partners'] as const;
    const records = new Map<Collection, Entity[]>(
      collections.map((collection) => [
        collection,
        this.data.get(collection) ?? [],
      ]),
    );
    await this.postgres.transaction((client) =>
      this.postgres.save(client, records, new Map(), true),
    );
  }

  platformSettings() {
    return this.findOne('settings', (item) => item.id === PLATFORM_SETTINGS_ID) ??
      this.create('settings', { ...platformSettingsDefaults, id: PLATFORM_SETTINGS_ID });
  }

  findUser(id: string) {
    return this.postgres.enabled
      ? this.postgres.user(id)
      : this.findOne('users', (item) => item.id === id);
  }

  list(collection: Collection, filters: Record<string, unknown> = {}) {
    this.expireReservations();
    return this.requireCollection(collection).filter(
      (item) =>
        !(collection === 'orders' && item.status === 'EXPIRED') &&
        Object.entries(filters).every(
          ([key, value]) =>
            paginationKeys.has(key) ||
            value === undefined ||
            value === '' ||
            this.searchText(item[key]).includes(this.searchText(value)),
        ),
    );
  }

  get(collection: Collection, id: string) {
    this.expireReservations();
    const item = this.requireCollection(collection).find(
      (candidate) => candidate.id === id,
    );
    if (!item) throw new NotFoundException(`${collection}:${id} not found`);
    return item;
  }

  findOne(collection: Collection, predicate: (item: Entity) => boolean) {
    this.expireReservations();
    return this.requireCollection(collection).find(predicate);
  }

  private expireReservations() {
    const scoped = this.requestData.getStore();
    if (scoped && !scoped.has('orders')) return;
    const time = Date.now();
    for (const order of this.requireCollection('orders')) {
      if (
        order.status !== 'PENDING_PAYMENT' ||
        typeof order.paymentExpiresAt !== 'number' ||
        order.paymentExpiresAt > time ||
        this.requireCollection('payments').some(
          (payment) =>
            payment.orderId === order.id && payment.status === 'SUCCEEDED',
        )
      )
        continue;
      const updatedAt = new Date(time).toISOString();
      Object.assign(order, { status: 'EXPIRED', updatedAt });
      const reservedIds = new Set(orderInventoryPlotIds(order));
      for (const plot of this.requireCollection('plots')) {
        if (reservedIds.has(plot.id) && plot.status === 'RESERVED')
          Object.assign(plot, { status: 'AVAILABLE', updatedAt });
      }
      for (const payment of this.requireCollection('payments')) {
        if (payment.orderId === order.id && payment.status === 'PENDING') {
          Object.assign(payment, { status: 'EXPIRED', updatedAt });
        }
      }
    }
  }

  create(collection: Collection, values: Record<string, unknown>) {
    const timestamp = now();
    const item: Entity = {
      id: randomUUID(),
      createdAt: timestamp,
      updatedAt: timestamp,
      ...values,
    };
    this.requireCollection(collection).push(item);
    return item;
  }

  update(collection: Collection, id: string, values: Record<string, unknown>) {
    const item = this.get(collection, id);
    Object.assign(item, values, { updatedAt: now() });
    return item;
  }

  requireFields(body: Record<string, unknown>, fields: string[]) {
    const missing = fields.filter(
      (field) => body[field] === undefined || body[field] === '',
    );
    if (missing.length)
      throw new BadRequestException(`Missing fields: ${missing.join(', ')}`);
  }

  notify(
    userId: string,
    type: string,
    title: string,
    data: Record<string, unknown> = {},
  ) {
    return this.create('notifications', {
      userId,
      type,
      title,
      data,
      readAt: null,
    });
  }

  audit(
    actorId: string,
    action: string,
    resourceType: string,
    resourceId: string,
    changes: Record<string, unknown> = {},
  ) {
    return this.create('auditLogs', {
      actorId,
      action,
      resourceType,
      resourceId,
      changes,
    });
  }

  private requireCollection(collection: Collection) {
    const records = this.requestData.getStore();
    if (this.postgres.enabled && !records)
      throw new Error('PostgreSQL store accessed outside a transaction');
    const items = (records ?? this.data).get(collection);
    if (!items) throw new Error(`Unknown collection ${collection}`);
    return items;
  }

  private searchText(value: unknown) {
    if (value === null || value === undefined) return '';
    return typeof value === 'object'
      ? JSON.stringify(value).toLowerCase()
      : `${value as string | number | boolean}`.toLowerCase();
  }
}
