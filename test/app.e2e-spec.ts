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
      await worker.processNext();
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
    await request(app.getHttpServer()).patch(receiptUrl)
      .set('Authorization', bearer('user-customer')).expect(200);
    await request(app.getHttpServer()).patch(receiptUrl)
      .set('Authorization', bearer('user-customer')).expect(200);
    const completed = await request(app.getHttpServer()).get(orderUrl).set('Authorization', bearer('user-customer')).expect(200);
    expect(completed.body.status).toBe('COMPLETED');

    await request(app.getHttpServer()).post(`${orderUrl}/claim`)
      .set('Authorization', bearer('user-farmer')).send({ content: 'Hàng bị dập' }).expect(403);
    const claim = await request(app.getHttpServer()).post(`${orderUrl}/claim`)
      .set('Authorization', bearer('user-customer')).send({ content: 'Hàng bị dập' }).expect(201);
    expect(claim.body.status).toBe('OPEN');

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
    const registration = await request(app.getHttpServer())
      .post('/api/v1/auth/farmer/register')
      .send({
        name: 'Nông dân mới',
        email: 'new-farmer@homefarm.vn',
        password: 'secret123',
        phone: '0900000000',
        farmName: 'Vườn mới',
        region: 'Tiền Giang',
      })
      .expect(201);

    expect(registration.body.user.role).toBe('FARMER');
    expect(registration.body.user.status).toBe('PENDING_APPROVAL');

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
