import { emit, farmerWalletBalance, recordPayment } from '../../platform/events/domain-events.js';
import { Paginated } from '../../platform/pagination.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import type { Request } from 'express';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  ForbiddenException,
  Header,
  Param,
  Patch,
  Post,
  Query,
  Redirect,
  Req,
  HttpCode,
  UseGuards,
  NotFoundException,
} from '@nestjs/common';
import { ManualPlatformTransaction } from '../../platform/platform-persistence.interceptor.js';
import { PlatformStore } from '../../platform/platform-store.service.js';
import { PortalAuthGuard } from '../../platform/auth/portal-auth.guard.js';
import { PermissionsGuard } from '../../platform/auth/permissions.guard.js';
import { RequirePermissions } from '../../platform/auth/permissions.decorator.js';
import { RolesGuard } from '../../platform/auth/roles.guard.js';
import { Roles } from '../../platform/auth/roles.decorator.js';
import { CurrentUser } from '../../platform/auth/current-user.decorator.js';
import type { Entity } from '../../platform/domain.js';
import { sandboxPage } from './sandbox-page.js';
import {
  confirmSharedMomoPayment,
  createMomoCheckout,
  processMomoRefund,
  verifyMomoNotification,
} from './momo-sandbox.js';
import {
  createVnpayCheckout,
  verifyVnpayCallback,
  vnpayFrontendReturn,
} from './vnpay-sandbox.js';

const sandboxMethods = new Map([
  ['MOMO', 'Ví MoMo'],
  ['MOBILE_BANKING', 'Mobile Banking'],
  ['VNPAY', 'VNPay'],
]);

@Controller()
export class PaymentController {
  constructor(private readonly store: PlatformStore) {}

  @Post('payments/intents')
  @ManualPlatformTransaction()
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('CUSTOMER')
  async createIntent(
    @Body() body: Record<string, unknown>,
    @CurrentUser() customer: Entity,
    @Req() request: Request,
  ) {
    const intent = await this.store.run(() =>
      this.prepareIntent(body, customer),
    );
    if (
      (intent.mode !== 'MOMO_SANDBOX' && intent.mode !== 'VNPAY_SANDBOX') ||
      typeof intent.checkoutUrl === 'string'
    )
      return intent;

    if (intent.mode === 'VNPAY_SANDBOX') {
      const forwarded = request.headers['x-forwarded-for'];
      const ipAddress =
        (Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(',')[0])
          ?.trim() || request.ip || '127.0.0.1';
      const checkoutUrl = createVnpayCheckout({
        paymentId: intent.id,
        orderId: String(intent.orderId),
        amount: Number(intent.amount),
        expiresAt: Number(intent.expiresAt),
        ipAddress,
      });
      return this.store.run(() => {
        const payment = this.store.get('payments', intent.id);
        if (payment.status !== 'PENDING')
          throw new BadRequestException('Payment is no longer pending');
        this.store.update('payments', payment.id, { checkoutUrl });
        return { ...intent, checkoutUrl };
      });
    }

    // The pending attempt is committed before calling MoMo. A retry reuses its ID.
    const checkoutUrl = await createMomoCheckout(
      intent.id,
      Number(intent.amount),
    );
    return this.store.run(() => {
      const order = this.store.get('orders', String(intent.orderId));
      const payment = this.store.get('payments', intent.id);
      if (order.status !== 'PENDING_PAYMENT' || payment.status !== 'PENDING')
        throw new BadRequestException('Order is not awaiting payment');
      this.store.update('payments', payment.id, { checkoutUrl });
      return { ...intent, checkoutUrl };
    });
  }

  private prepareIntent(body: Record<string, unknown>, customer: Entity) {
    this.requireSandbox();
    this.store.requireFields(body, ['orderId', 'provider']);
    const provider =
      typeof body.provider === 'string' ? body.provider.toUpperCase() : '';
    if (!sandboxMethods.has(provider))
      throw new BadRequestException('Unsupported sandbox payment method');
    const order = this.store.get('orders', String(body.orderId));
    if (order.customerId !== customer.id)
      throw new NotFoundException('Order not found');
    if (order.status !== 'PENDING_PAYMENT' || this.successfulPayment(order.id))
      throw new BadRequestException('Order is not awaiting payment');
    if (provider === 'MOMO' && process.env.MOMO_SANDBOX_ENABLED === 'true') {
      const amount = Number(order.total);
      if (!Number.isSafeInteger(amount) || amount <= 0)
        throw new BadRequestException(
          'MoMo requires a positive integer VND amount',
        );
      const payment =
        this.store.findOne(
          'payments',
          (item) =>
            item.orderId === order.id &&
            item.mode === 'MOMO_SANDBOX' &&
            item.status === 'PENDING',
        ) ??
        this.store.create('payments', {
          orderId: order.id,
          customerId: customer.id,
          provider,
          amount,
          mode: 'MOMO_SANDBOX',
          status: 'PENDING',
        });
      return {
        id: payment.id,
        orderId: order.id,
        provider,
        amount,
        status: payment.status,
        mode: 'MOMO_SANDBOX' as const,
        checkoutUrl:
          typeof payment.checkoutUrl === 'string'
            ? payment.checkoutUrl
            : undefined,
        expiresAt: order.paymentExpiresAt,
      };
    }
    if (provider === 'VNPAY' && process.env.VNPAY_SANDBOX_ENABLED === 'true') {
      const amount = Number(order.total);
      if (!Number.isSafeInteger(amount) || amount <= 0)
        throw new BadRequestException('VNPay requires a positive integer VND amount');
      const payment = this.store.findOne('payments', (item) =>
        item.orderId === order.id && item.mode === 'VNPAY_SANDBOX' && item.status === 'PENDING') ??
        this.store.create('payments', {
          orderId: order.id, customerId: customer.id, provider, amount,
          mode: 'VNPAY_SANDBOX', status: 'PENDING',
        });
      return {
        id: payment.id, orderId: order.id, provider, amount,
        status: payment.status, mode: 'VNPAY_SANDBOX' as const,
        checkoutUrl: typeof payment.checkoutUrl === 'string' ? payment.checkoutUrl : undefined,
        expiresAt: order.paymentExpiresAt,
      };
    }
    const token = randomBytes(32).toString('base64url');
    const payment = this.store.create('payments', {
      orderId: order.id,
      customerId: order.customerId,
      provider,
      sandboxTokenHash: this.hash(token),
      amount: order.total,
      status: 'PENDING',
      providerReference: null,
    });
    return {
      id: payment.id,
      orderId: payment.orderId,
      provider,
      amount: payment.amount,
      status: payment.status,
      mode: 'SANDBOX' as const,
      expiresAt: order.paymentExpiresAt,
      checkoutUrl: `/api/v1/payments/sandbox/${payment.id}?token=${token}`,
    };
  }
  @Get('payments/sandbox/:id')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async checkout(
    @Param('id') id: string,
    @Query('token') token: string,
    @Query('scan') scan: string,
    @Req() request: Request,
  ) {
    const payment = this.sandboxPayment(id, token);
    if (payment.status !== 'PENDING') return this.result(payment.status);
    const method =
      sandboxMethods.get(String(payment.provider)) ?? 'Thanh toán trực tuyến';
    const order = this.store.get('orders', String(payment.orderId));
    const expires = new Date(Number(order.paymentExpiresAt)).toLocaleString(
      'vi-VN',
      { timeZone: 'Asia/Ho_Chi_Minh' },
    );
    const summary = `<dl class="summary">
      <dt>Số tiền mô phỏng</dt><dd class="total">${Number(payment.amount).toLocaleString('vi-VN')} ₫</dd>
      <dt class="deadline">Hạn thanh toán · giờ Việt Nam</dt><dd>${expires}</dd>
    </dl>`;
    if (scan === '1') {
      return sandboxPage(
        `Xác nhận · ${method}`,
        `<div class="layout">${summary}<section class="checkout">
          <h2>Xác nhận thanh toán</h2>
          <form method="post"><button class="button" type="submit">Thanh toán bằng ${method}</button></form>
        </section></div>`,
      );
    }
    const origin =
      process.env.PAYMENT_SANDBOX_ORIGIN ??
      (process.env.VERCEL_URL
        ? `https://${process.env.VERCEL_URL}`
        : `${request.protocol}://${request.get('host')}`);
    const scanUrl = new URL(`/api/v1/payments/sandbox/${payment.id}`, origin);
    scanUrl.searchParams.set('token', token);
    scanUrl.searchParams.set('scan', '1');
    const qr = await QRCode.toDataURL(scanUrl.href);
    return sandboxPage(
      `Thanh toán thử nghiệm · ${method}`,
      `<div class="layout">${summary}<section class="checkout">
        <h2>Tiếp tục thanh toán</h2>
        <a class="button" href="?token=${encodeURIComponent(token)}&amp;scan=1">Tiếp tục trên thiết bị này</a>
        <figure>
          <img class="qr" src="${qr}" width="256" height="256" alt="Mã QR mở trang xác nhận thanh toán demo">
          <figcaption>Hoặc quét QR bằng camera điện thoại.</figcaption>
        </figure>
        <p class="note">Nếu đóng trang, đơn tiếp tục chờ thanh toán đến khi hết hạn.</p>
      </section></div>`,
    );
  }

  @Post('payments/sandbox/:id')
  @HttpCode(200)
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  complete(
    @Param('id') id: string,
    @Query('token') token: string,
    @Query('scan') scan: string,
  ) {
    const payment = this.sandboxPayment(id, token);
    if (scan !== '1')
      throw new BadRequestException('Open the payment confirmation page first');
    if (payment.status !== 'PENDING') return this.result(payment.status);
    const order = this.store.get('orders', String(payment.orderId));
    if (order.status !== 'PENDING_PAYMENT' || this.successfulPayment(order.id))
      throw new BadRequestException('Order is not awaiting payment');
    this.settle(payment, order);
    return this.result('SUCCEEDED');
  }

  @Post('payments/momo/ipn')
  @ManualPlatformTransaction()
  @HttpCode(204)
  async momoIpn(@Body() body: Record<string, unknown>) {
    verifyMomoNotification(body);
    if (
      typeof body.orderId !== 'string' ||
      body.requestId !== body.orderId ||
      typeof body.resultCode !== 'number'
    )
      throw new BadRequestException('Invalid MoMo transaction identifiers');
    const paymentId = body.orderId;
    const payment = await this.store.run(() => {
      const current = this.store.get('payments', paymentId);
      if (current.mode !== 'MOMO_SANDBOX' || current.amount !== body.amount)
        throw new BadRequestException('MoMo notification does not match payment');
      return current;
    });
    if (
      body.resultCode !== 0 ||
      payment.status === 'SUCCEEDED' ||
      payment.status === 'REQUIRES_RECONCILIATION' ||
      payment.status === 'REFUNDED'
    )
      return;
    if (
      !(await confirmSharedMomoPayment(paymentId, Number(payment.amount), body.transId))
    )
      throw new BadRequestException(
        'MoMo sandbox has not confirmed this payment',
      );

    // Re-read after the provider call because the reservation may have expired.
    await this.store.run(() => {
      const current = this.store.get('payments', paymentId);
      if (
        current.status === 'SUCCEEDED' ||
        current.status === 'REQUIRES_RECONCILIATION' ||
        current.status === 'REFUNDED'
      )
        return;
      const order = this.store.get('orders', String(current.orderId));
      if (
        current.status !== 'PENDING' ||
        order.status !== 'PENDING_PAYMENT' ||
        this.successfulPayment(order.id)
      ) {
        this.store.update('payments', current.id, {
          status: 'REQUIRES_RECONCILIATION',
          providerReference: body.transId,
        });
        this.store.notify(
          String(order.customerId),
          'PAYMENT_REQUIRES_RECONCILIATION',
          'Đã nhận thông báo thanh toán. Giao dịch đang được đối soát.',
          { orderId: order.id },
        );
        return;
      }
      this.settle(current, order, body.transId);
    });
  }

  @Get('payments/vnpay/ipn')
  @ManualPlatformTransaction()
  @HttpCode(200)
  async vnpayIpn(@Query() query: Record<string, unknown>) {
    return this.store.run(() => this.processVnpayCallback(query));
  }

  @Get('payments/vnpay/return')
  @ManualPlatformTransaction()
  @Redirect()
  async vnpayReturn(@Query() query: Record<string, unknown>) {
    let orderId: string | undefined;
    let result: 'success' | 'failed' | 'invalid' = 'invalid';
    await this.store.run(() => {
      const response = this.processVnpayCallback(query);
      const paymentId = typeof query.vnp_TxnRef === 'string' ? query.vnp_TxnRef : undefined;
      if (paymentId) {
        const payment = this.store.findOne('payments', (item) => item.id === paymentId);
        if (payment) orderId = String(payment.orderId);
      }
      result = response.RspCode === '00' || response.RspCode === '02'
        ? query.vnp_ResponseCode === '00' && query.vnp_TransactionStatus === '00'
          ? 'success' : 'failed'
        : 'invalid';
    });
    return { url: vnpayFrontendReturn(orderId, result), statusCode: 302 };
  }

  private processVnpayCallback(query: Record<string, unknown>) {
    if (!verifyVnpayCallback(query)) return { RspCode: '97', Message: 'Invalid signature' };
    const paymentId = query.vnp_TxnRef;
    if (typeof paymentId !== 'string') return { RspCode: '01', Message: 'Order not found' };
    const payment = this.store.findOne('payments', (item) => item.id === paymentId);
    if (!payment || payment.mode !== 'VNPAY_SANDBOX')
      return { RspCode: '01', Message: 'Order not found' };
    if (String(Number(payment.amount) * 100) !== query.vnp_Amount)
      return { RspCode: '04', Message: 'Invalid amount' };
    if (payment.status === 'SUCCEEDED')
      return { RspCode: '02', Message: 'Order already confirmed' };
    if (query.vnp_ResponseCode !== '00' || query.vnp_TransactionStatus !== '00') {
      if (payment.status === 'PENDING') this.store.update('payments', payment.id, { status: 'FAILED' });
      return { RspCode: '00', Message: 'Confirm success' };
    }
    const order = this.store.get('orders', String(payment.orderId));
    if (payment.status !== 'PENDING' || order.status !== 'PENDING_PAYMENT' || this.successfulPayment(order.id)) {
      this.store.update('payments', payment.id, {
        status: 'REQUIRES_RECONCILIATION', providerReference: query.vnp_TransactionNo,
      });
      this.store.notify(String(order.customerId), 'PAYMENT_REQUIRES_RECONCILIATION',
        'Đã nhận thông báo thanh toán VNPay. Giao dịch đang được đối soát.', { orderId: order.id });
      return { RspCode: '00', Message: 'Confirm success' };
    }
    this.settle(payment, order, query.vnp_TransactionNo);
    return { RspCode: '00', Message: 'Confirm success' };
  }

  private settle(payment: Entity, order: Entity, providerReference?: unknown) {
    const updated = this.store.update('payments', payment.id, {
      status: 'SUCCEEDED',
      providerReference,
      succeededAt: new Date().toISOString(),
    });
    if (process.env.HOMEFARM_SPLIT_MODE === 'true') {
      emit(this.store, 'payment.succeeded.v1', order.id, {
        orderId: order.id,
        paymentId: payment.id,
        customerId: String(order.customerId),
      });
      return;
    }
    recordPayment(this.store, order, updated);
    this.store.notify(
      String(order.customerId),
      'PAYMENT_SUCCEEDED',
      'Thanh toán thành công',
      { orderId: order.id },
    );
  }

  private successfulPayment(orderId: string) {
    return this.store.findOne(
      'payments',
      (payment) =>
        payment.orderId === orderId && payment.status === 'SUCCEEDED',
    );
  }

  private requireSandbox() {
    if (
      process.env.PAYMENT_SANDBOX_ENABLED !== 'true' &&
      process.env.NODE_ENV !== 'test'
    )
      throw new NotFoundException('Payment sandbox is disabled');
  }

  private hash(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  private sandboxPayment(id: string, token: unknown) {
    this.requireSandbox();
    const payment = this.store.get('payments', id);
    if (
      typeof token !== 'string' ||
      payment.sandboxTokenHash !== this.hash(token)
    )
      throw new NotFoundException('Sandbox payment not found');
    return payment;
  }

  private result(status: unknown) {
    const title =
      status === 'SUCCEEDED'
        ? 'Thanh toán thử thành công'
        : status === 'EXPIRED'
          ? 'Giao dịch đã hết hạn'
          : 'Lượt thanh toán đã kết thúc';
    return sandboxPage(
      title,
      `<p class="result">Bạn có thể quay lại ứng dụng để kiểm tra đơn hàng.</p>
      ${status === 'SUCCEEDED' ? '<a class="button result-action" href="https://home-farm-two.vercel.app/orders" referrerpolicy="no-referrer">Về đơn hàng</a>' : ''}`,
    );
  }

  @Get('payments')
  @Paginated('payment.payments')
  @UseGuards(PortalAuthGuard)
  list(@Query() query: Record<string, string>, @CurrentUser() actor: Entity) {
    if (actor.role === 'CUSTOMER') {
      const ownedOrders = new Set(this.store.list('orders')
        .filter((order) => order.customerId === actor.id).map((order) => order.id));
      return this.store.list('payments', query)
        .filter((payment) => typeof payment.orderId === 'string' && ownedOrders.has(payment.orderId));
    }
    const isAdmin = actor.role === 'ADMIN' || actor.role === 'SUPER_ADMIN';
    if (!isAdmin || !Array.isArray(actor.permissions) || !actor.permissions.includes('FINANCE_MANAGE'))
      throw new ForbiddenException('Access to payments is denied');
    return this.store.list('payments', query);
  }
  @Get('payments/refund-candidates')
  @UseGuards(PortalAuthGuard, RolesGuard, PermissionsGuard)
  @Roles('ADMIN', 'SUPER_ADMIN')
  @RequirePermissions('FINANCE_MANAGE')
  refundCandidates() {
    const orders = new Map(this.store.list('orders').map((order) => [order.id, order]));
    return this.store.list('payments')
      .filter((payment) => {
        const order = orders.get(String(payment.orderId));
        return Boolean(payment.refundId || (order && this.refundEligible(payment, order)) ||
          payment.status === 'REQUIRES_RECONCILIATION');
      })
      .map((payment) => this.refundView(payment));
  }

  @Post('payments/:id/refund')
  @ManualPlatformTransaction()
  @UseGuards(PortalAuthGuard, RolesGuard, PermissionsGuard)
  @Roles('ADMIN', 'SUPER_ADMIN')
  @RequirePermissions('FINANCE_MANAGE')
  async refund(@Param('id') id: string, @Body() body: Record<string, unknown>, @CurrentUser() admin: Entity) {
    const job = await this.store.run(() => {
      const payment = this.store.get('payments', id);
      if (payment.status === 'REFUNDED' || Number(payment.refundLeaseUntil) > Date.now())
        return { view: this.refundView(payment) };
      const order = this.store.get('orders', String(payment.orderId));
      if (!this.refundEligible(payment, order))
        throw new BadRequestException('Chỉ hoàn tiền đơn đã hủy, đơn không đạt kiểm định trước giao hàng hoặc giao dịch cần đối soát.');

      const isMomo = payment.mode === 'MOMO_SANDBOX';
      if (!isMomo && typeof payment.sandboxTokenHash !== 'string')
        throw new BadRequestException('Giao dịch này cần đối soát hoàn tiền thủ công.');
      const amount = Number(payment.amount);
      const transId = payment.providerReference;
      if (!Number.isSafeInteger(amount) || amount <= 0 ||
          (isMomo && (amount < 1000 || amount > 50_000_000 || typeof transId !== 'number' ||
            !Number.isSafeInteger(transId) || transId <= 0)))
        throw new BadRequestException('Số tiền hoặc mã giao dịch gốc không hợp lệ để hoàn qua cổng.');

      const existingId = typeof payment.refundId === 'string' ? payment.refundId : undefined;
      const refundId = existingId ?? randomUUID();
      if (!existingId) {
        const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
        if (!reason || reason.length > 500)
          throw new BadRequestException('Nhập lý do hoàn tiền từ 1 đến 500 ký tự.');
        this.store.update('payments', id, {
          refundId, refundReason: reason, refundStatus: 'PENDING',
          refundRequestedAt: new Date().toISOString(),
        });
        this.store.update('orders', order.id, {
          refundStatus: 'PENDING', refundMode: isMomo ? 'MOMO_SANDBOX' : 'DEMO',
          ...(payment.status === 'SUCCEEDED' ? { refundBlockingPaymentId: payment.id } : {}),
        });
        this.store.audit(admin.id, 'REFUND_REQUESTED', 'PAYMENT', id, { refundId, reason });
      }

      if (!isMomo) return { view: this.completeRefund(payment, order) };

      const claim = randomUUID();
      this.store.update('payments', id, { refundClaim: claim, refundLeaseUntil: Date.now() + 60_000 });
      return { refundId, claim, amount, transId: Number(transId), query: Boolean(existingId) && body.retry !== true };
    });
    if ('view' in job) return job.view;

    const result = await processMomoRefund(
      { id: job.refundId, paymentId: id, amount: job.amount, transId: job.transId }, job.query,
    ).catch(() => ({ confirmed: false, resultCode: undefined, httpStatus: undefined }));
    return this.store.run(() => {
      const payment = this.store.get('payments', id);
      if (payment.refundClaim !== job.claim) return this.refundView(payment);
      const order = this.store.get('orders', String(payment.orderId));
      this.store.update('payments', id, {
        refundClaim: null, refundLeaseUntil: null,
        refundResultCode: result.resultCode ?? null, refundHttpStatus: result.httpStatus ?? null,
      });
      return result.confirmed ? this.completeRefund(payment, order) : this.refundView(payment);
    });
  }

  private refundEligible(payment: Entity, order: Entity) {
    if (payment.status === 'REQUIRES_RECONCILIATION')
      return payment.mode === 'MOMO_SANDBOX';
    if (payment.status !== 'SUCCEEDED' || order.shipmentId || order.handedOverAt)
      return false;
    if (order.refundBlockingPaymentId === payment.id && payment.refundId) return true;
    if (order.status === 'CANCELLED') return !this.store.findOne('walletEntries',
      (entry) => entry.orderId === order.id && entry.type === 'ORDER_REVENUE');

    return order.status === 'HARVESTED' && typeof order.harvestId === 'string' &&
      this.store.findOne('harvests', (harvest) =>
        harvest.id === order.harvestId && harvest.orderId === order.id && harvest.status === 'QA_FAILED',
      ) !== undefined;
  }

  private completeRefund(payment: Entity, order: Entity) {
    const latePayment = payment.status === 'REQUIRES_RECONCILIATION';
    const refundedAt = new Date().toISOString();
    const updated = this.store.update('payments', payment.id, {
      status: 'REFUNDED', refundStatus: 'SUCCEEDED', refundedAt,
    });
    this.store.update('orders', order.id, {
      refundStatus: 'SUCCEEDED', refundAmount: payment.amount, refundedAt,
      ...(latePayment ? {} : { status: 'REFUNDED', paymentStatus: 'REFUNDED', refundBlockingPaymentId: null }),
    });
    this.store.notify(
      String(order.customerId), 'PAYMENT_REFUNDED',
      payment.mode === 'MOMO_SANDBOX' ? 'MoMo Sandbox đã xác nhận hoàn tiền' : 'Đã ghi nhận hoàn tiền mô phỏng',
      { orderId: order.id },
    );
    return this.refundView(updated);
  }

  private refundView(payment: Entity) {
    const { id, orderId, amount, provider, mode, status, refundStatus, refundReason,
      refundedAt, refundResultCode, refundHttpStatus, refundId } = payment;
    return { id, orderId, amount, provider, mode, status, refundStatus, refundReason,
      refundedAt, refundResultCode, refundHttpStatus, refundId };
  }

  @Get('farmer-wallet/:farmerId')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('FARMER', 'ADMIN', 'SUPER_ADMIN')
  wallet(@Param('farmerId') farmerId: string, @CurrentUser() actor: Entity) {
    const allowed = actor.role === 'FARMER' ? actor.id === farmerId :
      Array.isArray(actor.permissions) && actor.permissions.includes('FINANCE_MANAGE');
    if (!allowed) throw new ForbiddenException('Access to this wallet is denied');
    const entries = this.store.list('walletEntries', { farmerId })
      .filter((entry) => entry.farmerId === farmerId);
    return {
      farmerId,
      balance: farmerWalletBalance(entries),
      entries,
      payouts: this.store.list('payouts', { farmerId }),
    };
  }
  @Post('farmer-wallet/payouts')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('FARMER')
  payout(@Body() body: Record<string, unknown>, @CurrentUser() actor: Entity) {
    this.store.requireFields(body, ['amount', 'bankAccount']);
    return this.store.create('payouts', {
      farmerId: actor.id, amount: body.amount, bankAccount: body.bankAccount, status: 'REQUESTED',
    });
  }
  @Patch('farmer-wallet/payouts/:id')
  @UseGuards(PortalAuthGuard, RolesGuard, PermissionsGuard)
  @Roles('ADMIN', 'SUPER_ADMIN')
  @RequirePermissions('FINANCE_MANAGE')
  updatePayout(@Param('id') id: string, @Body() body: Record<string, unknown>) {
    return this.store.update('payouts', id, body);
  }
}
