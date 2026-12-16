import { createHmac } from 'node:crypto';
import * as fruitCounting from '../src/modules/farming-diary/count-diary-fruit.js';
import { FruitCountWorker } from '../src/modules/farming-diary/fruit-count-worker.js';
import { issueAccessToken } from '../src/platform/auth/credentials.js';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { PlatformStore } from '../src/platform/platform-store.service.js';
import { AppModule } from './../src/app.module.js';

describe('AppController (e2e)', () => {
  const bearer = (id: string) => `Bearer ${issueAccessToken(id)}`;
  let app: INestApplication<App>;

  beforeEach(async () => {
    vi.stubEnv('AUTH_JWT_SECRET', 'home-farm-test-key-at-least-32-bytes');
    vi.stubEnv('PLATFORM_POSTGRES_URL', '');
    vi.stubEnv('FRUIT_COUNT_WORKER', 'false');
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
  });

  it('initializes missing platform settings and keeps subsequent edits', async () => {
    const store = app.get(PlatformStore);
    // Simulate a database provisioned without the singleton settings row.
    const initial = store.get('settings', 'platform-settings');
    initial.id = 'unused-test-settings';
    const settings = () => request(app.getHttpServer()).get('/api/v1/admin/settings')
      .set('Authorization', bearer('user-admin'));
    await settings().expect(200).expect(({ body }) => {
      expect(body).toMatchObject({ id: 'platform-settings', platformFeePercent: 18 });
    });
    await request(app.getHttpServer()).patch('/api/v1/admin/settings')
      .set('Authorization', bearer('user-admin'))
      .send({ diaryUpdatesPerWeek: 4 }).expect(200);
    await settings().expect(200).expect(({ body }) => {
      expect(body).toMatchObject({ id: 'platform-settings', diaryUpdatesPerWeek: 4 });
    });
    expect(store.list('settings').filter((item) => item.id === 'platform-settings')).toHaveLength(1);
  });

  it('signs login tokens, upgrades legacy passwords and rotates refresh tokens', async () => {
    const api = request(app.getHttpServer());
    const login = await api.post('/api/v1/auth/login')
      .send({ email: 'customer@homefarm.vn', password: '123456' }).expect(200);
    expect(login.body).toMatchObject({ success: true, code: 200, messageCode: 'success.auth.login' });
    expect(login.body).not.toHaveProperty('user');
    expect(login.body).not.toHaveProperty('accessToken');
    expect(login.body).not.toHaveProperty('refreshToken');
    const { user, accessToken, refreshToken } = login.body.data;
    expect(accessToken.split('.')).toHaveLength(3);
    expect(user.id).toBe('user-customer');
    expect(user.password).toBeUndefined();
    expect(app.get(PlatformStore).get('users', user.id).password).toMatch(/^scrypt\$/);
    await api.get('/api/v1/auth/me').set('Authorization', `Bearer ${accessToken}`).expect(200);
    await api.get('/api/v1/auth/me').set('x-user-id', user.id).expect(401);
    await api.get('/api/v1/auth/me').set('Authorization', `Bearer ${refreshToken}`).expect(401);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60_000);
    try {
      await api.get('/api/v1/auth/me').set('Authorization', `Bearer ${accessToken}`).expect(401);
    } finally {
      clock.mockRestore();
    }
    const refreshed = await api.post('/api/v1/auth/refresh').send({ refreshToken }).expect(200);
    await api.post('/api/v1/auth/refresh').send({ refreshToken }).expect(401);
    await api.post('/api/v1/auth/logout').send({ refreshToken: refreshed.body.data.refreshToken }).expect(200);
    await api.post('/api/v1/auth/refresh').send({ refreshToken: refreshed.body.data.refreshToken }).expect(401);
  });

  it('enforces ownership before returning or updating orders', async () => {
    const store = app.get(PlatformStore);
    const otherCustomer = store.create('users', { role: 'CUSTOMER', status: 'ACTIVE' });
    const otherFarmer = store.create('users', { role: 'FARMER', status: 'ACTIVE' });
    const plot = store.list('plots', { status: 'AVAILABLE' })[0];
    const api = request(app.getHttpServer());
    const order = await api.post('/api/v1/orders')
      .set('Authorization', bearer('user-customer'))
      .send({ customerId: otherCustomer.id, plotId: plot.id, planId: 'plan-seasonal', fulfillmentMethod: 'HOME_DELIVERY' })
      .expect(201);
    expect(order.body.customerId).toBe('user-customer');
    const list = await api.get('/api/v1/orders').set('Authorization', bearer(otherCustomer.id)).expect(200);
    expect(list.body.data).toEqual([]);
    await api.get(`/api/v1/orders/${order.body.id}`).set('Authorization', bearer(otherCustomer.id)).expect(403);
    await api.patch(`/api/v1/orders/${order.body.id}/cancel`).set('Authorization', bearer(otherCustomer.id)).expect(403);
    await api.patch(`/api/v1/orders/${order.body.id}/confirm`).set('Authorization', bearer(otherFarmer.id)).expect(403);
    const payment = store.create('payments', { orderId: order.body.id, status: 'SUCCEEDED' });
    const payments = await api.get('/api/v1/payments').set('Authorization', bearer(otherCustomer.id)).expect(200);
    expect(payments.body.data).toEqual([]);
    await api.post(`/api/v1/payments/${payment.id}/refund`).set('Authorization', bearer(otherCustomer.id)).expect(403);
    await api.get('/api/v1/farmer-wallet/user-farmer').set('Authorization', bearer(otherFarmer.id)).expect(403);
  });

  it('prevents overlapping lot and tree reservations and reprices a pending order', async () => {
    const store = app.get(PlatformStore);
    const farmId = store.list('farms')[0].id;
    const addPlot = (kind: 'LOT' | 'TREE', parentPlotId?: string) =>
      store.create('plots', { farmId, kind, parentPlotId, status: 'AVAILABLE', price: 100_000 });
    const api = request(app.getHttpServer());
    const reserve = (plotId: string) => api.post('/api/v1/orders')
      .set('Authorization', bearer('user-customer'))
      .send({ plotId, planId: 'plan-seasonal', fulfillmentMethod: 'FARM_PICKUP' });
    const lot = addPlot('LOT');
    const tree = addPlot('TREE', lot.id);
    const order = await reserve(tree.id).expect(201);
    await reserve(lot.id).expect(400);
    const map = await api.get(`/api/v1/farms/${farmId}/map`).expect(200);
    expect(map.body.plots).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: lot.id, available: false }),
      expect.objectContaining({ id: tree.id, available: false, parentPlotId: lot.id }),
    ]));
    const updated = await api.patch(`/api/v1/orders/${order.body.id}/plan`)
      .set('Authorization', bearer('user-customer'))
      .send({ planId: 'plan-guaranteed' }).expect(200);
    expect(updated.body).toMatchObject({ planId: 'plan-guaranteed', total: 125_000 });
    const secondLot = addPlot('LOT');
    const secondTree = addPlot('TREE', secondLot.id);
    await reserve(secondLot.id).expect(201);
    await reserve(secondTree.id).expect(400);
  });

  it('resolves accounts sharing an email by the requested login role', async () => {
    const store = app.get(PlatformStore);
    const email = 'same@example.com';
    const creds = { email, password: 'Shared-Test-Password-15' };
    const customer = store.create('users', { ...creds, status: 'ACTIVE', role: 'CUSTOMER' });
    const farmer = store.create('users', { ...creds, status: 'ACTIVE', role: 'FARMER' });
    const login = (role?: string) => request(app.getHttpServer())
      .post('/api/v1/auth/login').send({ ...creds, role });
    await login().expect(401);
    const customerLogin = await login('CUSTOMER').expect(200);
    expect(customerLogin.body.data.user.id).toBe(customer.id);
    const farmerLogin = await login('FARMER').expect(200);
    expect(farmerLogin.body.data.user.id).toBe(farmer.id);
  });

  it('scopes map positions to their lot and keeps an incomplete lot out of checkout', async () => {
    const store = app.get(PlatformStore);
    const api = request(app.getHttpServer());
    const farmId = 'farm-lamdong';
    const lot = store.create('plots', { farmId, kind: 'LOT', status: 'AVAILABLE', price: 100_000, mapRow: 1, mapColumn: 1 });
    const otherLot = store.create('plots', { farmId, kind: 'LOT', status: 'AVAILABLE', price: 100_000, mapRow: 1, mapColumn: 2 });
    const createTree = (parentPlotId: string) => api.post('/api/v1/farmer/plots')
      .set('Authorization', bearer('user-farmer'))
      .send({ farmId, parentPlotId, kind: 'TREE', name: 'A-01', cropType: 'Bưởi', season: 'Đông Xuân', price: 50_000, mapRow: 1, mapColumn: 1 });
    const tree = await createTree(lot.id).expect(201);
    await createTree(lot.id).expect(400);
    await createTree(otherLot.id).expect(201);
    const map = () => api.get(`/api/v1/farms/${farmId}/map`).expect(200);
    expect((await map()).body.plots).toContainEqual(expect.objectContaining({ id: lot.id, available: false, mapRow: 1, mapColumn: 1 }));
    await api.patch(`/api/v1/admin/approvals/${tree.body.approval.id}/decision`)
      .set('Authorization', bearer('user-admin')).send({ decision: 'APPROVED' }).expect(200);
    expect((await map()).body.plots).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: lot.id, available: true }),
      expect.objectContaining({ id: tree.body.plot.id, parentPlotId: lot.id, mapRow: 1, mapColumn: 1 }),
    ]));
  });

  it('saves farm and lot sketches and generates tree rows once per request', async () => {
    const api = request(app.getHttpServer());
    const farmer = bearer('user-farmer');
    const outline = [[5, 5], [95, 5], [95, 95], [5, 95]];
    const farm = await api.post('/api/v1/farmer/farms').set('Authorization', farmer)
      .send({ name: 'Vườn thử', region: 'Lâm Đồng', mapOutline: outline }).expect(201);
    const farmId = farm.body.id;
    const lotOutline = [[10, 10], [45, 10], [30, 45], [10, 35]];
    const lot = await api.post('/api/v1/farmer/plots').set('Authorization', farmer)
      .send({ farmId, kind: 'LOT', cropType: 'Bưởi', season: 'Đông Xuân', price: 500_000, mapOutline: lotOutline })
      .expect(201);
    const lotId = lot.body.plot.id;
    const payload = { count: 5, columns: 3, prefix: 'A', price: 100_000, requestId: 'tree-grid-test-123456' };
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await api.post(`/api/v1/farmer/plots/${lotId}/tree-grid`).set('Authorization', farmer)
        .send(payload).expect(201);
      expect(result.body.count).toBe(5);
    }
    const trees = await api.get(`/api/v1/farmer/plots?parentPlotId=${lotId}`).set('Authorization', farmer).expect(200);
    expect(trees.body.data).toHaveLength(5);
    expect(trees.body.data).toContainEqual(expect.objectContaining({ name: 'A-05', mapRow: 2, mapColumn: 2, status: 'PENDING_APPROVAL' }));
    await api.patch(`/api/v1/admin/approvals/${lot.body.approval.id}/decision`)
      .set('Authorization', bearer('user-admin')).send({ decision: 'APPROVED' }).expect(200);
    const createStandalone = (mapPin: [number, number]) =>
      api.post('/api/v1/farmer/plots').set('Authorization', farmer)
        .send({ farmId, kind: 'TREE', cropType: 'Bưởi', season: 'Đông Xuân', price: 100_000, mapPin });
    await createStandalone([20, 20]).expect(400);
    const standalone = await createStandalone([80, 80]).expect(201);
    await api.patch(`/api/v1/admin/approvals/${standalone.body.approval.id}/decision`)
      .set('Authorization', bearer('user-admin')).send({ decision: 'APPROVED' }).expect(200);
    const map = await api.get(`/api/v1/farms/${farmId}/map`).expect(200);
    expect(map.body.farm.mapOutline).toEqual(outline);
    expect(map.body.plots).toContainEqual(expect.objectContaining({ id: lotId, mapOutline: lotOutline, available: false }));
    expect(map.body.plots).toContainEqual(expect.objectContaining({
      id: standalone.body.plot.id, mapPin: [80, 80], parentPlotId: null, available: true,
    }));
  });

  it('edits and removes sketch drafts without publishing them before submission', async () => {
    const api = request(app.getHttpServer());
    const farmer = bearer('user-farmer');
    const route = '/api/v1/farmer/farms/farm-lamdong/sketch/items';
    const first = await api.post(route).set('Authorization', farmer)
      .send({ kind: 'TREE', mapPin: [10, 10], requestId: 'farmer-sketch-draft-1' }).expect(201);
    const url = `/api/v1/farmer/plots/${first.body.id}`;
    await api.get(`/api/v1/plots/${first.body.id}`).expect(404);
    const moved = await api.patch(`${url}/sketch`).set('Authorization', farmer)
      .send({ mapPin: [20, 20] }).expect(200);
    expect(moved.body).toMatchObject({ mapPin: [20, 20], status: 'SKETCH_DRAFT' });
    const submitted = await api.patch(url).set('Authorization', farmer)
      .send({ cropType: 'Na', season: 'Đông Xuân', price: 100_000 }).expect(200);
    expect(submitted.body.status).toBe('PENDING_APPROVAL');
    await api.patch(`${url}/sketch/remove`).set('Authorization', farmer).expect(200);
    const second = await api.post(route).set('Authorization', farmer)
      .send({ kind: 'TREE', mapPin: [20, 20], requestId: 'farmer-sketch-draft-2' }).expect(201);
    await api.patch(`/api/v1/farmer/plots/${second.body.id}/sketch/remove`).set('Authorization', farmer).expect(200);
    const items = await api.get('/api/v1/farmer/plots?includeSketch=true').set('Authorization', farmer).expect(200);
    expect(items.body.data).not.toContainEqual(expect.objectContaining({ id: second.body.id }));
    const lot = await api.post(route).set('Authorization', farmer)
      .send({ kind: 'LOT', mapOutline: [[2, 2], [15, 2], [7, 15]], requestId: 'farmer-sketch-draft-3' }).expect(201);
    const lotUrl = `/api/v1/farmer/plots/${lot.body.id}`;
    await api.post(`${lotUrl}/tree-grid`).set('Authorization', farmer)
      .send({ draft: true, count: 3, columns: 2, prefix: 'A', requestId: 'farmer-sketch-tree-grid' }).expect(201);
    const childrenUrl = `/api/v1/farmer/plots?includeSketch=true&parentPlotId=${lot.body.id}`;
    const children = await api.get(childrenUrl).set('Authorization', farmer).expect(200);
    expect(children.body.data).toHaveLength(3);
    expect(children.body.data).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'SKETCH_DRAFT', mapRow: 1, mapColumn: 1 }),
      expect.objectContaining({ status: 'SKETCH_DRAFT', mapRow: 1, mapColumn: 2 }),
      expect.objectContaining({ status: 'SKETCH_DRAFT', mapRow: 2, mapColumn: 1 }),
    ]));
    await api.patch(`${lotUrl}/sketch/remove`).set('Authorization', farmer).expect(200);
    const removed = await api.get(childrenUrl).set('Authorization', farmer).expect(200);
    expect(removed.body.data).toEqual([]);
  });

  it('creates and expands a lot from its total tree count', async () => {
    const api = request(app.getHttpServer());
    const farmer = bearer('user-farmer');
    const farmId = 'farm-lamdong';
    const created = await api.post('/api/v1/farmer/plots').set('Authorization', farmer)
      .send({ farmId, kind: 'LOT', name: 'Lô test', cropType: 'Xoài', season: 'Đông Xuân', price: 300_000, treeCount: 3 })
      .expect(201);
    const id = created.body.plot.id;
    const url = `/api/v1/farmer/plots/${id}`;
    const map = () => api.get(`/api/v1/farms/${farmId}/map`).expect(200);
    const visible = async () => (await map()).body.plots.filter((plot: { parentPlotId?: string }) => plot.parentPlotId === id);
    expect(await visible()).toHaveLength(0);
    await api.patch(`/api/v1/admin/approvals/${created.body.approval.id}/decision`)
      .set('Authorization', bearer('user-admin')).send({ decision: 'APPROVED' }).expect(200);
    const initial = await visible();
    expect(initial).toHaveLength(3);
    expect(initial.every((tree: { available: boolean }) => tree.available)).toBe(true);
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await api.patch(url).set('Authorization', farmer).send({ treeCount: 5 }).expect(200);
      expect(result.body.treeCount).toBe(5);
    }
    const expanded = await visible();
    expect(expanded).toHaveLength(5);
    expect(expanded).toEqual(expect.arrayContaining(initial));
    await api.patch(url).set('Authorization', farmer).send({ treeCount: 4 }).expect(400);
    await api.get(url).set('Authorization', farmer).expect(200).expect(({ body }) => {
      expect(body.treeCount).toBe(5);
    });
  });

  it('publishes a lot sample estimate separately from the finalized actual harvest', async () => {
    const store = app.get(PlatformStore);
    const lot = store.create('plots', { farmId: 'farm-lamdong', kind: 'LOT', status: 'ADOPTED', cropType: 'Bưởi' });
    const trees = Array.from({ length: 12 }, () =>
      store.create('plots', { farmId: 'farm-lamdong', kind: 'TREE', parentPlotId: lot.id, status: 'AVAILABLE' }));
    const order = store.create('orders', {
      plotId: lot.id, customerId: 'user-customer', status: 'CONFIRMED', adoptionKind: 'LOT',
      adoptedTreeIds: trees.map((tree) => tree.id),
    });
    const api = request(app.getHttpServer());
    const farmer = bearer('user-farmer');
    const journal = {
      plotId: lot.id, orderId: order.id, activityType: 'OTHER', growthStage: 'FRUITING',
      fruitObservations: [8, 10, 6].map((count, index) => ({ treeId: trees[index].id, count })),
      representativeSample: true,
    };
    const addJournal = () => api.post('/api/v1/farmer/journal').set('Authorization', farmer);
    await addJournal().send({ ...journal, fruitObservations: [journal.fruitObservations[0], journal.fruitObservations[0]] }).expect(400);
    await addJournal().send(journal).expect(201);
    const timeline = await api.get(`/api/v1/plots/${lot.id}/timeline`).expect(200);
    expect(timeline.body.diaries[0].fruitObservation).toEqual({
      observedFruitCount: 24, sampledTreeCount: 3, totalTreeCount: 12, estimatedLotFruitCount: 96,
    });
    expect(timeline.body.diaries[0].fruitObservations).toBeUndefined();
    const first = { orderId: order.id, batchId: 'lot-harvest-example-one', actualFruitCount: 42, actualYieldKg: 18, finalize: false };
    const harvest = () => api.post('/api/v1/farmer/harvests').set('Authorization', farmer);
    await harvest().send(first).expect(201);
    await harvest().send(first).expect(201);
    const readOrder = () => api.get(`/api/v1/orders/${order.id}`).set('Authorization', bearer('user-customer')).expect(200);
    expect((await readOrder()).body).toMatchObject({
      status: 'CONFIRMED', harvestActual: { fruitCount: 42, yieldKg: 18, batchCount: 1, finalized: false },
    });
    await harvest().send({ ...first, batchId: 'lot-harvest-example-two', actualFruitCount: 39, actualYieldKg: 16, finalize: true }).expect(201);
    expect((await readOrder()).body).toMatchObject({
      status: 'HARVESTED', harvestActual: { fruitCount: 81, yieldKg: 34, batchCount: 2, finalized: true },
    });
    expect(store.list('notifications').filter((item) => item.type === 'HARVEST_UPDATED')).toEqual([
      expect.objectContaining({ userId: 'user-customer', data: { orderId: order.id } }),
      expect.objectContaining({ userId: 'user-customer', data: { orderId: order.id } }),
    ]);

  });

  it('orders trees from different lots in one farm and scopes journal and harvest to those trees', async () => {
    const store = app.get(PlatformStore);
    const farmId = 'farm-lamdong';
    const lot = store.create('plots', { farmId, kind: 'LOT', status: 'AVAILABLE', price: 1_000_000 });
    const otherLot = store.create('plots', { farmId, kind: 'LOT', status: 'AVAILABLE', price: 1_000_000 });
    const trees = Array.from({ length: 5 }, (_, index) =>
      store.create('plots', { farmId, kind: 'TREE', parentPlotId: index % 2 ? otherLot.id : lot.id, status: 'AVAILABLE', price: 100_000 }));
    const foreignLot = store.create('plots', { farmId: 'other-farm', kind: 'LOT', status: 'AVAILABLE' });
    const foreignTree = store.create('plots', { farmId: 'other-farm', parentPlotId: foreignLot.id, kind: 'TREE', status: 'AVAILABLE' });
    const treeIds = trees.slice(0, 3).map((tree) => tree.id);
    const api = request(app.getHttpServer());
    const customer = bearer('user-customer');
    const farmer = bearer('user-farmer');
    const reserve = (plotId: string, treeIds?: string[]) => api.post('/api/v1/orders')
      .set('Authorization', customer).send({ plotId, treeIds, planId: 'plan-seasonal', fulfillmentMethod: 'FARM_PICKUP' });
    await reserve(lot.id, [treeIds[0], foreignTree.id]).expect(400);
    const initial = await reserve(lot.id, treeIds).expect(201);
    expect(initial.body).toMatchObject({ adoptionKind: 'TREE_GROUP', adoptionLotId: lot.id, adoptionLotIds: [lot.id, otherLot.id], adoptedTreeIds: treeIds, total: 300_000 });
    expect(store.get('plots', lot.id).status).toBe('AVAILABLE');
    await reserve(lot.id).expect(400);
    await reserve(trees[1].id).expect(400);
    await reserve(trees[3].id).expect(201);
    await api.patch(`/api/v1/orders/${initial.body.id}/cancel`).set('Authorization', customer).expect(200);
    for (const id of treeIds) expect(store.get('plots', id).status).toBe('AVAILABLE');
    const second = await reserve(lot.id, treeIds).expect(201);
    const orderId = second.body.id;
    store.update('orders', orderId, { status: 'PAID' });
    await api.patch(`/api/v1/farmer/orders/${orderId}/confirm`).set('Authorization', farmer).expect(200);
    for (const id of treeIds) expect(store.get('plots', id).status).toBe('ADOPTED');
    const farmerOrders = await api.get('/api/v1/farmer/orders')
      .set('Authorization', farmer).query({ q: orderId, status: 'CONFIRMED', size: 1 }).expect(200);
    expect(farmerOrders.body).toMatchObject({
      totalItems: 1, data: [{ id: orderId, customerName: store.get('users', 'user-customer').name }],
    });
    const journal = (treeId: string) => api.post('/api/v1/farmer/journal').set('Authorization', farmer)
      .send({ plotId: lot.id, orderId, activityType: 'OTHER', growthStage: 'FRUITING', fruitObservations: [{ treeId, count: 8 }] });
    await journal(trees[3].id).expect(400);
    const saved = await journal(treeIds[1]).expect(201);
    expect(store.list('notifications').find((item) => item.type === 'DIARY_MILESTONE')).toMatchObject({
      userId: 'user-customer', data: { orderId, diaryId: saved.body.id, plotId: lot.id },
    });
    expect((await api.get(`/api/v1/plots/${lot.id}/timeline`).expect(200)).body.diaries).toEqual([]);
    const timeline = await api.get(`/api/v1/orders/${orderId}/timeline`).set('Authorization', customer).expect(200);
    expect(timeline.body.diaries[0].fruitObservation).toMatchObject({ scope: 'TREE_GROUP', totalTreeCount: 3, sampledTreeCount: 1 });
    const anotherCustomer = store.create('users', { role: 'CUSTOMER', status: 'ACTIVE' });
    await api.get(`/api/v1/orders/${orderId}/timeline`).set('Authorization', bearer(anotherCustomer.id)).expect(404);
    const harvest = (treeId: string) => api.post('/api/v1/farmer/harvests').set('Authorization', farmer)
      .send({ orderId, batchId: 'three-tree-harvest-01', actualYieldKg: 999, actualFruitCount: 999, treeHarvests: [{ treeId, fruitCount: 8, yieldKg: 2 }] });
    await harvest(trees[3].id).expect(400);
    expect((await harvest(treeIds[1]).expect(201)).body).toMatchObject({ actualFruitCount: 8, actualYieldKg: 2 });
  });

  it('signs a public S3 image upload only for an authenticated farmer', async () => {
    vi.stubEnv('HOMEFARM_MEDIA_BUCKET', 'homefarm-demo');
    vi.stubEnv('HOMEFARM_MEDIA_REGION', 'ap-southeast-1');
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'test-key');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'test-secret');
    const api = request(app.getHttpServer());
    const path = '/api/v1/farmer/media/upload';
    const payload = { contentType: 'image/webp', size: 500 };
    await api.post(path).send(payload).expect(401);
    await api.post(path).set('Authorization', bearer('user-customer')).send(payload).expect(403);
    await api.post(path).set('Authorization', bearer('user-farmer'))
      .send({ ...payload, contentType: 'text/html' }).expect(400);
    await api.post(path).set('Authorization', bearer('user-farmer'))
      .send({ ...payload, size: 5 * 1024 * 1024 + 1 }).expect(400);
    const { body } = await api.post(path).set('Authorization', bearer('user-farmer'))
      .send(payload).expect(201);
    expect(body.url).toBe(`${body.uploadUrl}/${body.fields.key}`);
    expect(body.fields.key).toMatch(/^public\/media\/[0-9a-f-]{36}\.webp$/);
    expect(body.fields['x-amz-signature']).toMatch(/^[0-9a-f]{64}$/);
    const policy = JSON.parse(Buffer.from(body.fields.policy, 'base64').toString());
    expect(policy.conditions).toEqual(expect.arrayContaining([
      { bucket: 'homefarm-demo' }, { key: body.fields.key },
      { 'Content-Type': 'image/webp' }, ['content-length-range', 1, 5 * 1024 * 1024],
    ]));
    expect(JSON.stringify(body)).not.toContain('test-secret');
  });

  it('queues fruit analysis, limits review to the farmer, and publishes only the reviewed count', async () => {
    vi.stubEnv('FRUIT_COUNT_MEDIA_ORIGIN', 'http://localhost:3001');
    const analysis = vi.spyOn(fruitCounting, 'countDiaryFruit');
    const photo = 'http://localhost:3001/api/journal-media?image=12345678-1234-1234-1234-123456789012.jpg';
    analysis.mockResolvedValueOnce({ aiAnalysisStatus: 'FAILED' })
      .mockResolvedValueOnce({ aiAnalysisStatus: 'COMPLETED', fruitCount: 18, model: 'CITDET YOLO11m', fruitCountImageUrl: photo });
    const store = app.get(PlatformStore);
    const worker = app.get(FruitCountWorker);
    const anotherFarmer = store.create('users', { role: 'FARMER', status: 'ACTIVE' });
    const plotId = 'plot-demo-pomelo';
    store.update('plots', plotId, { customerId: 'user-customer' });
    const api = request(app.getHttpServer());
    const farmer = bearer('user-farmer');
    const entry = {
      plotId, activityType: 'WATERING', growthStage: 'FRUITING', mediaUrls: [photo],
      fruitCountImageUrl: photo, confirmedFruitCount: 900, fruitCount: 901, syncId: 'fruit-flow',
    };
    try {
      const created = await api.post('/api/v1/farmer/journal')
        .set('Authorization', farmer).send(entry).expect(201);
      expect(created.body.aiAnalysisStatus).toBe('PENDING');
      expect(created.body).not.toHaveProperty('confirmedFruitCount');
      expect(analysis).not.toHaveBeenCalled();
      const id = created.body.id;
      await api.post('/api/v1/farmer/journal').set('Authorization', farmer).send(entry).expect(201)
        .expect((response) => expect(response.body.id).toBe(id));
      await api.get(`/api/v1/farmer/journal/${id}`).set('Authorization', bearer(anotherFarmer.id)).expect(403);
      await worker.processNext();
      expect(store.get('diaries', id).aiAnalysisStatus).toBe('FAILED');
      await api.post(`/api/v1/farmer/ai/${id}/retry`).set('Authorization', farmer).send({}).expect(201);
      await api.post(`/api/v1/farmer/ai/${id}/run`).set('Authorization', bearer(anotherFarmer.id)).expect(403);
      await api.post(`/api/v1/farmer/ai/${id}/run`).set('Authorization', farmer).expect(201);
      await api.post(`/api/v1/farmer/ai/${id}/run`).set('Authorization', farmer).expect(409);
      expect(store.get('diaries', id).fruitCount).toBe(18);
      const timeline = `/api/v1/plots/${plotId}/timeline`;
      const pending = await api.get(timeline).expect(200);
      expect(pending.body.diaries[0]).not.toHaveProperty('fruitCount');
      expect(pending.body.diaries[0]).not.toHaveProperty('confirmedFruitCount');
      const review = { imageUrl: photo, fruitCount: 18, confirmedFruitCount: 16 };
      await api.post(`/api/v1/farmer/ai/${id}/confirm`).set('Authorization', bearer(anotherFarmer.id)).send(review).expect(403);
      await api.post(`/api/v1/farmer/ai/${id}/confirm`).set('Authorization', farmer).send(review).expect(201);
      const confirmed = await api.get(timeline).expect(200);
      expect(confirmed.body.diaries[0]).toMatchObject({ confirmedFruitCount: 16, fruitCountImageUrl: photo, growthStage: 'FRUITING' });
      expect(confirmed.body.diaries[0]).not.toHaveProperty('fruitCount');
      await api.post(`/api/v1/farmer/ai/${id}/confirm`).set('Authorization', farmer).send(review).expect(201);
      expect(store.list('notifications').filter((item) => item.type === 'DIARY_FRUIT_CONFIRMED')).toEqual([
        expect.objectContaining({ userId: 'user-customer', data: { diaryId: id, plotId } }),
      ]);

    } finally {
      analysis.mockRestore();
    }
  });

  it('publishes the growth stage with no analysis for a flowering diary', async () => {
    const api = request(app.getHttpServer());
    const created = await api.post('/api/v1/farmer/journal')
      .set('Authorization', bearer('user-farmer'))
      .send({ plotId: 'plot-demo-pomelo', activityType: 'WATERING', growthStage: 'FLOWERING' })
      .expect(201);
    expect(created.body.growthStage).toBe('FLOWERING');
    expect(created.body).not.toHaveProperty('aiAnalysisStatus');
    expect(created.body).not.toHaveProperty('confirmedFruitCount');
  });

  it('links journals to the confirmed order and paginates the exact plot history', async () => {
    const store = app.get(PlatformStore);
    const plotId = 'plot-demo-pomelo';
    const order = store.create('orders', { plotId, status: 'CONFIRMED' });
    const waiting = store.create('orders', { plotId, status: 'PAID' });
    const farmer = bearer('user-farmer');
    const api = request(app.getHttpServer());
    const entry = { plotId, orderId: order.id, activityType: 'WATERING', description: 'Tưới cây' };
    await api.post('/api/v1/farmer/journal').set('Authorization', farmer)
      .send({ ...entry, orderId: waiting.id }).expect(400);
    await api.post('/api/v1/farmer/journal').set('Authorization', farmer)
      .send({ ...entry, plotId: 'plot-demo-mango' }).expect(400);
    const created = await api.post('/api/v1/farmer/journal').set('Authorization', farmer).send(entry).expect(201);
    expect(created.body.orderId).toBe(order.id);
    await api.post('/api/v1/farmer/journal').set('Authorization', farmer).send(entry).expect(201);
    const list = await api.get(`/api/v1/farmer/journal?plotId=${plotId}&page=2&size=1`)
      .set('Authorization', farmer).expect(200);
    expect(list.body).toMatchObject({ page: 2, totalPages: 2, totalItems: 2, hasNext: false });
    expect(list.body.data).toHaveLength(1);
    const byOrder = await api.get('/api/v1/farmer/journal').set('Authorization', farmer)
      .query({ orderId: order.id, q: 'tuoi cay', size: 1 }).expect(200);
    expect(byOrder.body).toMatchObject({ totalItems: 2, data: [{ orderId: order.id }] });
    const excluded = await api.get('/api/v1/farmer/journal').set('Authorization', farmer)
      .query({ orderId: order.id.slice(0, 8) }).expect(200);
    expect(excluded.body.totalItems).toBe(0);
    const edited = await api.patch(`/api/v1/farmer/journal/${created.body.id}`).set('Authorization', farmer)
      .send({ description: 'Đã tưới và kiểm tra quả', plotId: 'plot-demo-mango' }).expect(200);
    expect(edited.body).toMatchObject({ description: 'Đã tưới và kiểm tra quả', plotId, orderId: order.id });
    const timeline = await api.get(`/api/v1/plots/${plotId}/timeline`).expect(200);
    expect(timeline.body.diaries[0]).not.toHaveProperty('orderId');
  });

  it('/api/v1 (GET)', () => {
    return request(app.getHttpServer())
      .get('/api/v1')
      .expect(200)
      .expect('Hello World!');
  });

  it.each([false, true])('completes an adoption order (legacy handover: %s)', async (legacyHandover) => {
    const plots = await request(app.getHttpServer())
      .get('/api/v1/plots?status=AVAILABLE')
      .expect(200);
    expect(plots.body.data.length).toBeGreaterThan(0);

    const order = await request(app.getHttpServer())
      .post('/api/v1/orders')
      .set('Authorization', bearer('user-customer'))
      .send({
        customerId: 'user-customer',
        plotId: plots.body.data[0].id,
        planId: 'plan-seasonal',
        fulfillmentMethod: 'HOME_DELIVERY',
      })
      .expect(201);

    const intent = await request(app.getHttpServer())
      .post('/api/v1/payments/intents')
      .set('Authorization', bearer('user-customer'))
      .send({ orderId: order.body.id, provider: 'MOMO' })
      .expect(201);

    const checkoutUrl = String(intent.body.checkoutUrl);
    await request(app.getHttpServer())
      .get(checkoutUrl)
      .expect(200)
      .expect(/data:image\/png;base64/);
    await request(app.getHttpServer())
      .post(checkoutUrl.split('?')[0])
      .send({ status: 'SUCCEEDED' })
      .expect(404);
    await request(app.getHttpServer())
      .post(`${checkoutUrl}&scan=1`)
      .expect(200)
      .expect(/Thanh toán thử thành công/);

    await request(app.getHttpServer())
      .patch(`/api/v1/orders/${order.body.id}/confirm`)
      .set('Authorization', bearer('user-farmer'))
      .send({ farmerId: 'user-farmer' })
      .expect(200);

    const contract = await request(app.getHttpServer())
      .post(`/api/v1/contracts/${order.body.id}/activate`)
      .set('Authorization', bearer('user-farmer'))
      .send({ certificateName: 'Gia đình An' })
      .expect(201);

    expect(contract.body.status).toBe('ACTIVE');

    const orderUrl = `/api/v1/orders/${order.body.id}`;
    const receiptUrl = `/api/v1/shipments/orders/${order.body.id}/receipt`;
    await request(app.getHttpServer()).patch(receiptUrl)
      .set('Authorization', bearer('user-customer')).expect(400);

    const harvest = await request(app.getHttpServer()).post('/api/v1/farmer/harvests')
      .set('Authorization', bearer('user-farmer'))
      .send({ orderId: order.body.id, actualYieldKg: 30, imageUrls: ['https://example.com/harvest.jpg'], note: 'Thu hoạch buổi sáng' }).expect(201);
    const progressUrl = `/api/v1/farmer/harvests/${harvest.body.id}/progress`;
    await request(app.getHttpServer()).patch(progressUrl)
      .set('Authorization', bearer('user-farmer')).send({ step: 'HANDED_OVER' }).expect(400);
    await request(app.getHttpServer()).post('/api/v1/quality-checks')
      .send({ harvestId: harvest.body.id, result: 'PASSED', inspectorId: 'user-admin' }).expect(201);
    const compliance = await request(app.getHttpServer()).get('/api/v1/admin/compliance')
      .set('Authorization', bearer('user-admin')).expect(200);
    expect(compliance.body.qualityChecks.find((check: { harvestId: string }) => check.harvestId === harvest.body.id)?.harvest)
      .toMatchObject({ actualYieldKg: 30, note: 'Thu hoạch buổi sáng', imageUrls: ['https://example.com/harvest.jpg'] });
    await request(app.getHttpServer()).patch(progressUrl)
      .set('Authorization', bearer('user-farmer')).send({ step: 'PACKED' }).expect(200);
    if (legacyHandover) {
      const store = app.get(PlatformStore);
      await store.run(() => store.update('harvests', harvest.body.id, { handedOverAt: new Date().toISOString() }));
    } else {
      for (let attempt = 0; attempt < 2; attempt++) {
        await request(app.getHttpServer()).patch(progressUrl)
          .set('Authorization', bearer('user-farmer')).send({ step: 'HANDED_OVER' }).expect(200);
      }
    }
    const handedOver = await request(app.getHttpServer()).get(orderUrl).set('Authorization', bearer('user-customer')).expect(200);
    expect(handedOver.body.status).toBe(legacyHandover ? 'HARVESTED' : 'FULFILLING');
    expect(handedOver.body.handedOverAt).toBeTruthy();
    const orders = await request(app.getHttpServer()).get('/api/v1/orders?customerId=user-customer').set('Authorization', bearer('user-customer')).expect(200);
    expect(orders.body.data.find((item: { id: string }) => item.id === order.body.id)?.handedOverAt)
      .toBe(handedOver.body.handedOverAt);

    await request(app.getHttpServer()).patch(receiptUrl)
      .set('Authorization', bearer('user-farmer')).expect(403);
    const walletRequest = () => request(app.getHttpServer()).get('/api/v1/farmer/wallet')
      .set('Authorization', bearer('user-farmer')).expect(200);
    const financeRequest = () => request(app.getHttpServer()).get('/api/v1/admin/finance')
      .set('Authorization', bearer('user-admin')).expect(200);
    const walletBefore = await walletRequest();
    const financeBefore = await financeRequest();
    expect(walletBefore.body.entries.filter((entry: { orderId: string }) => entry.orderId === order.body.id)).toEqual([]);
    await request(app.getHttpServer()).patch(receiptUrl)
      .set('Authorization', bearer('user-customer')).expect(200);
    await request(app.getHttpServer()).patch(receiptUrl)
      .set('Authorization', bearer('user-customer')).expect(200);
    const completed = await request(app.getHttpServer()).get(orderUrl).set('Authorization', bearer('user-customer')).expect(200);
    expect(completed.body.status).toBe('COMPLETED');
    const fee = Math.round(order.body.total * 18 / 100);
    const farmerRevenue = order.body.total - fee;
    const wallet = await walletRequest();
    const orderEntries = wallet.body.entries.filter((entry: { orderId: string }) => entry.orderId === order.body.id);
    expect(orderEntries).toHaveLength(2);
    expect(orderEntries).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'ORDER_REVENUE', amount: farmerRevenue }),
      expect.objectContaining({ type: 'PLATFORM_FEE', amount: fee }),
    ]));
    expect(wallet.body.balance).toBe(walletBefore.body.balance + farmerRevenue);
    const paymentWallet = await request(app.getHttpServer()).get('/api/v1/farmer-wallet/user-farmer')
      .set('Authorization', bearer('user-farmer')).expect(200);
    expect(paymentWallet.body.balance).toBe(wallet.body.balance);
    expect((await financeRequest()).body.platformRevenue).toBe(financeBefore.body.platformRevenue + fee);

    await request(app.getHttpServer()).post(`${orderUrl}/claim`)
      .set('Authorization', bearer('user-farmer')).send({ content: 'Hàng bị dập' }).expect(403);
    const photo = 'data:image/jpeg;base64,' + Buffer.from([255, 216, 255, 224, 255, 217]).toString('base64');
    const claimRequest = () => request(app.getHttpServer()).post(`${orderUrl}/claim`)
      .set('Authorization', bearer('user-customer'));
    await claimRequest().send({ content: 'Hàng bị dập', photo: 'data:image/svg+xml;base64,PHN2Zz4=' }).expect(400);
    const claim = await claimRequest().send({ content: 'Hàng bị dập', photo }).expect(201);
    expect(claim.body).toMatchObject({ status: 'OPEN' });
    expect(claim.body).not.toHaveProperty('claimPhoto');
    expect((await claimRequest().send({ content: 'Hàng bị dập', photo }).expect(201)).body.id).toBe(claim.body.id);

    const ticketUrl = `/api/v1/admin/support/${claim.body.id}`;
    await request(app.getHttpServer()).get(ticketUrl)
      .set('Authorization', bearer('user-customer')).expect(403);
    await request(app.getHttpServer()).get(ticketUrl)
      .set('Authorization', bearer('user-admin')).expect(200)
      .expect((response) => expect(response.body.claimPhoto).toBe(photo));
    await request(app.getHttpServer()).patch(ticketUrl)
      .set('Authorization', bearer('user-admin')).send({ status: 'IN_PROGRESS', resolution: 'Đang kiểm tra ảnh.' })
      .expect(200);

    await request(app.getHttpServer()).get(`${orderUrl}/claim`)
      .set('Authorization', bearer('user-farmer')).expect(403);
    const claims = await request(app.getHttpServer()).get(`${orderUrl}/claim`)
      .set('Authorization', bearer('user-customer')).expect(200);
    expect(claims.body).toEqual([expect.objectContaining({
      id: claim.body.id, hasPhoto: true, status: 'IN_PROGRESS', resolution: 'Đang kiểm tra ảnh.',
    })]);
    expect(claims.body[0]).not.toHaveProperty('claimPhoto');

    const conversationUrl = `${orderUrl}/conversation`;
    await request(app.getHttpServer()).post(conversationUrl)
      .set('Authorization', bearer('user-customer')).send({ content: 'Hỏi về bảo quản' }).expect(201);
    await request(app.getHttpServer()).post(conversationUrl)
      .set('Authorization', bearer('user-farmer')).send({ content: 'Bảo quản mát' }).expect(201);
    const conversation = await request(app.getHttpServer()).get(conversationUrl)
      .set('Authorization', bearer('user-customer')).expect(200);
    expect(conversation.body.map((message: { senderId: string }) => message.senderId).sort())
      .toEqual(['user-customer', 'user-farmer']);
    await request(app.getHttpServer()).get(conversationUrl)
      .set('Authorization', bearer('user-admin')).expect(403);

  });

  it('enforces ADMIN and FARMER portal permissions', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/admin/dashboard')
      .set('Authorization', bearer('user-admin'))
      .expect(200);

    await request(app.getHttpServer())
      .get('/api/v1/admin/dashboard')
      .set('Authorization', bearer('user-farmer'))
      .expect(403);

    await request(app.getHttpServer())
      .get('/api/v1/farmer/dashboard')
      .set('Authorization', bearer('user-farmer'))
      .expect(200);

    await request(app.getHttpServer())
      .get('/api/v1/farmer/dashboard')
      .set('Authorization', bearer('user-admin'))
      .expect(403);

    await request(app.getHttpServer()).get('/api/v1/admin/users').expect(401);
  });

  it('runs the farmer submission and admin approval flow', async () => {
    const submission = await request(app.getHttpServer())
      .post('/api/v1/farmer/plots')
      .set('Authorization', bearer('user-farmer'))
      .send({
        farmId: 'farm-lamdong',
        cropType: 'Xoài Cát Hòa Lộc',
        season: 'Xuân 2027',
        price: 4800000,
        kind: 'LOT',
        imageUrls: ['/images/orchards/mekong-garden.webp', '/images/orchards/mango.webp'],
      })
      .expect(201);

    expect(submission.body.plot.status).toBe('PENDING_APPROVAL');
    const approvalUrl = '/api/v1/admin/approvals/' + submission.body.approval.id;
    const approval = await request(app.getHttpServer()).get(approvalUrl)
      .set('Authorization', bearer('user-admin')).expect(200);
    expect(approval.body).toMatchObject({
      subject: 'Xoài Cát Hòa Lộc', status: 'PENDING',
      resource: { kind: 'LOT', farmName: 'Vườn xanh Lâm Đồng', ownerName: 'Nông dân mẫu', region: 'Lâm Đồng' },
    });
    await request(app.getHttpServer()).get(approvalUrl)
      .set('Authorization', bearer('user-farmer')).expect(403);

    const detailUrl = '/api/v1/farmer/plots/' + submission.body.plot.id;
    const detail = await request(app.getHttpServer()).get(detailUrl)
      .set('Authorization', bearer('user-farmer')).expect(200);
    expect(detail.body.kind).toBe('LOT');
    expect(detail.body.imageUrls).toHaveLength(2);
    await request(app.getHttpServer()).get(detailUrl)
      .set('Authorization', bearer('user-customer')).expect(403);
    await request(app.getHttpServer()).patch(detailUrl)
      .set('Authorization', bearer('user-farmer')).send({ imageUrls: ['/images/orchards/mango.webp'] }).expect(200);
    const publicPlot = await request(app.getHttpServer()).get('/api/v1/plots/' + submission.body.plot.id).expect(200);
    expect(publicPlot.body.imageUrls).toEqual(['/images/orchards/mango.webp']);


    await request(app.getHttpServer())
      .patch(`/api/v1/admin/approvals/${submission.body.approval.id}/decision`)
      .set('Authorization', bearer('user-admin'))
      .send({ decision: 'APPROVED', note: 'Hồ sơ hợp lệ' })
      .expect(200);

    const plots = await request(app.getHttpServer())
      .get('/api/v1/farmer/plots')
      .set('Authorization', bearer('user-farmer'))
      .expect(200);

    expect(
      plots.body.data.find(
        (item: { id: string }) => item.id === submission.body.plot.id,
      ).status,
    ).toBe('AVAILABLE');
  });

  it('allows farmer registration but requires admin approval before login', async () => {
    const register = () => request(app.getHttpServer()).post('/api/v1/auth/farmer/register');
    const profile = {
        name: 'Nông dân mới',
        email: 'new-farmer@homefarm.vn',
        password: 'secret123',
        phone: '0900000000',
        farmName: 'Vườn mới',
        region: 'Tiền Giang',
        address: 'Xã Tân Mỹ',
        businessDescription: 'Trồng bưởi',
        bankName: 'Ngân hàng demo',
        bankAccountHolder: 'Nông dân mới',
        bankAccountLast4: '1234',
        policyVersion: 'demo-v1',
    };
    await register().send(profile).expect(400);
    await register().send({ ...profile, acceptedPolicies: true, bankAccountLast4: '0123456789' }).expect(400);
    await register().send({ ...profile, acceptedPolicies: true, licensePhoto: 'data:image/svg+xml;base64,PHN2Zz4=' }).expect(400);
    const licensePhoto = 'data:image/jpeg;base64,' + Buffer.from([255, 216, 255, 224, 255, 217]).toString('base64');
    const registration = await register().send({ ...profile, acceptedPolicies: true, licensePhoto }).expect(201);
    expect(registration.body.partner).not.toHaveProperty('licensePhoto');

    expect(registration.body.user.role).toBe('FARMER');
    expect(registration.body.user.status).toBe('PENDING_APPROVAL');
    const approval = await request(app.getHttpServer())
      .get(`/api/v1/admin/approvals/${registration.body.approvalId}`)
      .set('Authorization', bearer('user-admin')).expect(200);
    expect(approval.body.licensePhoto).toBe(licensePhoto);
    const queue = await request(app.getHttpServer()).get('/api/v1/admin/approvals')
      .set('Authorization', bearer('user-admin')).expect(200);
    expect(queue.body.data.find((item: { id: string }) => item.id === registration.body.approvalId))
      .not.toHaveProperty('licensePhoto');
    expect(approval.body.resource).toMatchObject({
      address: 'Xã Tân Mỹ',
      businessDescription: 'Trồng bưởi',
      contactEmail: profile.email,
      bankAccountLast4: '1234',
      policyVersion: 'demo-v1',
      policiesAcceptedAt: expect.any(String),
    });

    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'new-farmer@homefarm.vn', password: 'secret123' })
      .expect(401);

    await request(app.getHttpServer())
      .patch(`/api/v1/admin/approvals/${registration.body.approvalId}/decision`)
      .set('Authorization', bearer('user-admin'))
      .send({ decision: 'APPROVED' })
      .expect(200);

    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'new-farmer@homefarm.vn', password: 'secret123' })
      .expect(200);
  });

  it('records customer contact details and policy consent for the admin profile', async () => {
    const api = request(app.getHttpServer());
    const profile = {
      name: 'Khách hàng mới',
      email: 'new-customer@homefarm.vn',
      phone: '0901234567',
      region: 'Lâm Đồng',
      address: 'Đường Hoa',
      password: 'secret123',
    };
    await api.post('/api/v1/auth/register').send(profile).expect(400);
    const created = await api.post('/api/v1/auth/register')
      .send({ ...profile, policyVersion: 'customer-demo-v1', acceptedPolicies: true }).expect(201);
    const path = `/api/v1/admin/users/${created.body.user.id}`;
    const admin = bearer('user-admin');
    const detail = await api.get(path).set('Authorization', admin).expect(200);
    expect(detail.body).toMatchObject({
      name: profile.name, phone: profile.phone, region: profile.region, address: profile.address,
      policyVersion: 'customer-demo-v1', policiesAcceptedAt: expect.any(String),
    });
    expect(detail.body).not.toHaveProperty('password');
    const updated = await api.patch(path).set('Authorization', admin)
      .send({ address: 'Đường Mới', policyVersion: 'forged' }).expect(200);
    expect(updated.body).toMatchObject({
      address: 'Đường Mới', policyVersion: 'customer-demo-v1', policiesAcceptedAt: detail.body.policiesAcceptedAt,
    });
  });

  it('limits customer management to registered customers and supports deactivation', async () => {
    const api = request(app.getHttpServer());
    const admin = bearer('user-admin');
    const users = await api.get('/api/v1/admin/users').set('Authorization', admin).expect(200);
    expect(users.body.data.map((user: { id: string }) => user.id)).toEqual(['user-customer']);
    await api.post('/api/v1/admin/users').set('Authorization', admin)
      .send({ name: 'Tạo hộ', email: 'new@homefarm.vn', role: 'CUSTOMER' }).expect(400);
    await api.patch('/api/v1/admin/users/user-farmer').set('Authorization', admin)
      .send({ status: 'INACTIVE' }).expect(404);
    await api.patch('/api/v1/admin/users/user-customer').set('Authorization', admin)
      .send({ name: 'Khách hàng đã cập nhật', status: 'INACTIVE' }).expect(200)
      .expect(({ body }) => expect(body).toMatchObject({ status: 'INACTIVE', name: 'Khách hàng đã cập nhật' }));
    await api.get('/api/v1/auth/me').set('Authorization', bearer('user-customer')).expect(401);
    await api.patch('/api/v1/admin/users/user-customer').set('Authorization', admin)
      .send({ status: 'ACTIVE' }).expect(200);
    await api.get('/api/v1/auth/me').set('Authorization', bearer('user-customer')).expect(200);
  });

  it('only lets Super Admin create admins and assign permissions', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/admin/users')
      .set('Authorization', bearer('user-admin'))
      .send({
        name: 'Admin trái phép',
        email: 'forbidden-admin@homefarm.vn',
        role: 'ADMIN',
      })
      .expect(400);

    const created = await request(app.getHttpServer())
      .post('/api/v1/super-admin/admins')
      .set('Authorization', bearer('user-super-admin'))
      .send({
        name: 'Admin báo cáo',
        email: 'report-admin@homefarm.vn',
        password: 'secret123',
        permissions: ['DASHBOARD_READ', 'ANALYTICS_READ'],
      })
      .expect(201);

    await request(app.getHttpServer())
      .get('/api/v1/admin/dashboard')
      .set('Authorization', bearer(created.body.id))
      .expect(200);

    await request(app.getHttpServer())
      .get('/api/v1/admin/finance')
      .set('Authorization', bearer(created.body.id))
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/api/v1/super-admin/admins/${created.body.id}/permissions`)
      .set('Authorization', bearer('user-admin'))
      .send({ permissions: ['FINANCE_MANAGE'] })
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/api/v1/super-admin/admins/${created.body.id}/permissions`)
      .set('Authorization', bearer('user-super-admin'))
      .send({ permissions: ['DASHBOARD_READ', 'FINANCE_MANAGE'] })
      .expect(200);

    await request(app.getHttpServer())
      .get('/api/v1/admin/finance')
      .set('Authorization', bearer(created.body.id))
      .expect(200);
  });

  it('paginates the filtered list and rejects invalid sizes', async () => {
    const response = await request(app.getHttpServer())
      .get(
        '/api/v1/plots?status=AVAILABLE&farmId=farm-lamdong&page=2&size=1&sortBy=id&sortDirection=ASC',
      )
      .expect(200);
    expect(response.body).toMatchObject({
      success: true,
      code: 200,
      page: 2,
      size: 1,
      totalItems: 2,
      totalPages: 2,
      hasNext: false,
      hasPrevious: true,
      data: [{ id: 'plot-tomato-01' }],
    });
    await request(app.getHttpServer())
      .get('/api/v1/plots?size=101')
      .expect(400);
  });

  it('gives a tree reservation to only one of two simultaneous buyers', async () => {
    const store = app.get(PlatformStore);
    const secondBuyer = store.create('users', { role: 'CUSTOMER', status: 'ACTIVE' });
    const http = request(app.getHttpServer());
    const results = await Promise.all(['user-customer', secondBuyer.id].map((customerId) =>
      http.post('/api/v1/orders').set('Authorization', bearer(customerId)).send({
        plotId: 'plot-tomato-01',
        planId: 'plan-seasonal',
        fulfillmentMethod: 'HOME_DELIVERY',
      }),
    ));
    expect(results.map((result) => result.status).sort()).toEqual([201, 400]);
  });

  it.each([false, true])('handles concurrent duplicate MoMo IPNs (expired: %s)', async (expired) => {
    vi.stubEnv('MOMO_PARTNER_CODE', 'HOMEFARM_TEST');
    vi.stubEnv('MOMO_ACCESS_KEY', 'test-access');
    vi.stubEnv('MOMO_SECRET_KEY', 'test-secret');
    const store = app.get(PlatformStore);
    const http = request(app.getHttpServer());
    const { body: order } = await http.post('/api/v1/orders')
      .set('Authorization', bearer('user-customer')).send({
        plotId: 'plot-tomato-01',
        planId: 'plan-seasonal',
        fulfillmentMethod: 'HOME_DELIVERY',
      }).expect(201);
    const payment = store.create('payments', {
      orderId: order.id, amount: order.total, mode: 'MOMO_SANDBOX',
      status: 'PENDING', provider: 'MOMO', customerId: 'user-customer',
    });
    const fields = {
      amount: order.total, extraData: '', message: 'ok', orderId: payment.id,
      orderInfo: 'Home Farm', orderType: 'momo_wallet', partnerCode: 'HOMEFARM_TEST',
      payType: 'qr', requestId: payment.id, responseTime: Date.now(),
      resultCode: 0, transId: 12345,
    };
    const signature = createHmac('sha256', 'test-secret')
      .update(['accessKey=test-access', ...Object.entries(fields).map(([key, value]) => `${key}=${value}`)].join('&'))
      .digest('hex');
    const clock = expired ? vi.spyOn(Date, 'now').mockReturnValue(order.paymentExpiresAt) : undefined;
    try {
      await Promise.all(Array.from({ length: 2 }, () =>
        http.post('/api/v1/payments/momo/ipn').send({ ...fields, signature }).expect(204),
      ));
      expect(store.get('payments', payment.id)).toMatchObject({
        status: expired ? 'REQUIRES_RECONCILIATION' : 'SUCCEEDED',
        providerReference: 12345,
      });
      if (expired) {
        expect(store.get('orders', order.id).status).toBe('EXPIRED');
        expect(store.get('plots', 'plot-tomato-01').status).toBe('AVAILABLE');
      }
      const type = expired ? 'PAYMENT_REQUIRES_RECONCILIATION' : 'PAYMENT_SUCCEEDED';
      expect(store.list('notifications').filter((item) => item.type === type)).toHaveLength(1);
    } finally {
      clock?.mockRestore();
    }
  });

  it('creates a signed VNPay Sandbox checkout and verifies its IPN', async () => {
    vi.stubEnv('VNPAY_SANDBOX_ENABLED', 'true');
    vi.stubEnv('VNPAY_TMN_CODE', 'TESTCODE');
    vi.stubEnv('VNPAY_HASH_SECRET', 'test-vnpay-secret');
    vi.stubEnv('VNPAY_API_ORIGIN', 'https://api.example.com');
    vi.stubEnv('VNPAY_FRONTEND_RETURN_URL', 'https://shop.example.com/checkout');
    const http = request(app.getHttpServer());
    const store = app.get(PlatformStore);
    const { body: order } = await http.post('/api/v1/orders')
      .set('Authorization', bearer('user-customer')).send({
        plotId: 'plot-tomato-01', planId: 'plan-seasonal', fulfillmentMethod: 'HOME_DELIVERY',
      }).expect(201);
    const { body: intent } = await http.post('/api/v1/payments/intents')
      .set('Authorization', bearer('user-customer'))
      .send({ orderId: order.id, provider: 'VNPAY' }).expect(201);
    const checkout = new URL(intent.checkoutUrl);
    expect(checkout.origin).toBe('https://sandbox.vnpaytest.vn');
    expect(intent.mode).toBe('VNPAY_SANDBOX');
    expect(checkout.searchParams.get('vnp_TmnCode')).toBe('TESTCODE');
    expect(checkout.searchParams.get('vnp_Amount')).toBe(String(order.total * 100));
    expect(checkout.searchParams.get('vnp_ReturnUrl'))
      .toBe('https://api.example.com/api/v1/payments/vnpay/return');

    await http.get('/api/v1/payments/vnpay/ipn')
      .query({ vnp_TxnRef: intent.id, vnp_SecureHash: '0'.repeat(128) })
      .expect(200).expect({ RspCode: '97', Message: 'Invalid signature' });
    const callback: Record<string, string> = {
      vnp_TmnCode: 'TESTCODE', vnp_Amount: String(order.total * 100),
      vnp_TxnRef: intent.id, vnp_ResponseCode: '00', vnp_TransactionStatus: '00',
      vnp_TransactionNo: '14523456', vnp_PayDate: '20261216120000',
    };
    const encode = (value: string) => encodeURIComponent(value).replace(/%20/g, '+');
    const data = Object.entries(callback).sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => `${encode(key)}=${encode(value)}`).join('&');
    callback.vnp_SecureHash = createHmac('sha512', 'test-vnpay-secret').update(data).digest('hex');
    await http.get('/api/v1/payments/vnpay/ipn').query(callback)
      .expect(200).expect({ RspCode: '00', Message: 'Confirm success' });
    expect(store.get('payments', intent.id)).toMatchObject({
      status: 'SUCCEEDED', providerReference: '14523456',
    });
    expect(store.get('orders', order.id).status).toBe('PAID');
    await http.get('/api/v1/payments/vnpay/return').query(callback).redirects(0)
      .expect(302).expect('Location',
        `https://shop.example.com/checkout?orderId=${order.id}&vnpay=success`);
    await http.get('/api/v1/payments/vnpay/ipn').query(callback)
      .expect(200).expect({ RspCode: '02', Message: 'Order already confirmed' });
  });

  it('reconciles a MoMo refund after a timeout without creating a second refund', async () => {
    vi.stubEnv('MOMO_PARTNER_CODE', 'HOMEFARM_TEST');
    vi.stubEnv('MOMO_ACCESS_KEY', 'test-access');
    vi.stubEnv('MOMO_SECRET_KEY', 'test-secret');
    const store = app.get(PlatformStore);
    const order = store.create('orders', { customerId: 'user-customer', status: 'CANCELLED' });
    const payment = store.create('payments', {
      orderId: order.id, amount: 150_000, mode: 'MOMO_SANDBOX', provider: 'MOMO',
      status: 'SUCCEEDED', providerReference: 12345,
    });
    const http = request(app.getHttpServer());
    const path = `/api/v1/payments/${payment.id}/refund`;
    const admin = bearer('user-admin');
    await http.post(path).set('Authorization', bearer('user-customer')).send({ reason: 'Hủy đơn' }).expect(403);
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    fetchMock.mockRejectedValueOnce(new Error('provider response lost'));
    try {
      const first = await http.post(path).set('Authorization', admin).send({ reason: 'Hủy đơn' }).expect(201);
      expect(first.body).toMatchObject({ status: 'SUCCEEDED', refundStatus: 'PENDING' });
      expect(store.get('orders', order.id).status).toBe('CANCELLED');
      const original = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
      expect(original).toMatchObject({
        orderId: first.body.refundId, requestId: first.body.refundId, amount: 150_000, transId: 12345,
      });
      expect(original.orderId).not.toBe(payment.id);

      fetchMock.mockImplementationOnce(async (_url, options) => {
        const query = JSON.parse(String(options?.body));
        expect(query.orderId).toBe(payment.id);
        return Response.json({
          partnerCode: 'HOMEFARM_TEST', orderId: payment.id, requestId: query.requestId,
          resultCode: 0, transId: 12345, refundTrans: [
            { orderId: original.orderId, amount: 150_000, resultCode: 0, transId: 54321 },
          ],
        });
      });
      await http.post(path).set('Authorization', admin).send({}).expect(201)
        .expect(({ body }) => expect(body).toMatchObject({ status: 'REFUNDED', refundId: original.orderId }));
      await http.post(path).set('Authorization', admin).send({ retry: true }).expect(201);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const detail = await http.get(`/api/v1/orders/${order.id}`)
        .set('Authorization', bearer('user-customer')).expect(200);
      expect(detail.body).toMatchObject({
        status: 'REFUNDED', paymentStatus: 'REFUNDED', refundStatus: 'SUCCEEDED', refundAmount: 150_000,
      });
      expect(store.list('notifications').filter((item) => item.type === 'PAYMENT_REFUNDED')).toHaveLength(1);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('simulates one full refund for a failed QA check before shipment', async () => {
    const store = app.get(PlatformStore);
    const order = store.create('orders', { customerId: 'user-customer', status: 'HARVESTED' });
    const harvest = store.create('harvests', { orderId: order.id, status: 'QA_PASSED' });
    store.update('orders', order.id, { harvestId: harvest.id });
    const payment = store.create('payments', {
      orderId: order.id, amount: 150_000, provider: 'VNPAY', status: 'SUCCEEDED', sandboxTokenHash: 'demo',
    });
    const http = request(app.getHttpServer());
    const post = () => http.post(`/api/v1/payments/${payment.id}/refund`)
      .set('Authorization', bearer('user-admin')).send({ reason: 'Kiểm định không đạt' });
    await post().expect(400);
    store.update('harvests', harvest.id, { status: 'QA_FAILED' });
    const [first, second] = await Promise.all([post().expect(201), post().expect(201)]);
    expect(first.body).toMatchObject({ status: 'REFUNDED', refundStatus: 'SUCCEEDED' });
    expect(second.body.refundId).toBe(first.body.refundId);
    expect(store.list('notifications').filter((item) => item.type === 'PAYMENT_REFUNDED')).toHaveLength(1);
  });

  it('releases unpaid reservations after 15 minutes and excludes them from orders', async () => {
    const http = request(app.getHttpServer());
    const { body: order } = await http
      .post('/api/v1/orders')
      .set('Authorization', bearer('user-customer'))
      .send({
        customerId: 'user-customer',
        plotId: 'plot-tomato-01',
        planId: 'plan-seasonal',
        fulfillmentMethod: 'HOME_DELIVERY',
      })
      .expect(201);
    const { body: payment } = await http
      .post('/api/v1/payments/intents')
      .set('Authorization', bearer('user-customer'))
      .send({ orderId: order.id, provider: 'VNPAY' })
      .expect(201);
    const checkoutUrl = String(payment.checkoutUrl);
    await http.get(checkoutUrl).expect(200);
    await http
      .get(`/api/v1/orders/${order.id}`)
      .set('Authorization', bearer('user-customer'))
      .expect(200)
      .expect(/PENDING_PAYMENT/);
    const clock = vi
      .spyOn(Date, 'now')
      .mockReturnValue(Number(payment.expiresAt));
    try {
      await http
        .post(`${checkoutUrl}&scan=1`)
        .expect(200)
        .expect(/Giao dịch đã hết hạn/);
      const orders = await http.get('/api/v1/orders')
        .set('Authorization', bearer('user-customer')).expect(200);
      expect(orders.body.totalItems).toBe(0);
      await http
        .get('/api/v1/plots/plot-tomato-01')
        .expect(200)
        .expect(/AVAILABLE/);
    } finally {
      clock.mockRestore();
    }
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await app.close();
  });
});
