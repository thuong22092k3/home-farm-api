import { Paginated } from '../../platform/pagination.js';
import { createHash, randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import type { Request } from 'express';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Query,
  Req,
  HttpCode,
  UseGuards,
  NotFoundException,
} from '@nestjs/common';
import { PlatformStore } from '../../platform/platform-store.service.js';
import { PortalAuthGuard } from '../../platform/auth/portal-auth.guard.js';
import { RolesGuard } from '../../platform/auth/roles.guard.js';
import { Roles } from '../../platform/auth/roles.decorator.js';
import { CurrentUser } from '../../platform/auth/current-user.decorator.js';
import type { Entity } from '../../platform/domain.js';
import { sandboxPage } from './sandbox-page.js';

const sandboxMethods = new Map([
  ['MOMO', 'Ví MoMo'],
  ['MOBILE_BANKING', 'Mobile Banking'],
  ['VNPAY', 'VNPay'],
]);

@Controller()
export class PaymentController {
  constructor(private readonly store: PlatformStore) {}

  @Post('payments/intents')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('CUSTOMER')
  createIntent(
    @Body() body: Record<string, unknown>,
    @CurrentUser() customer: Entity,
  ) {
    this.requireSandbox();
    this.store.requireFields(body, ['orderId', 'provider']);
    const provider =
      typeof body.provider === 'string' ? body.provider.toUpperCase() : '';
    if (!sandboxMethods.has(provider))
      throw new BadRequestException('Unsupported sandbox payment method');
    const order = this.store.get('orders', String(body.orderId));
    if (order.customerId !== customer.id)
      throw new NotFoundException('Order not found');
    if (order.status !== 'PENDING_PAYMENT')
      throw new BadRequestException('Order is not awaiting payment');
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
      mode: 'SANDBOX',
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
    if (order.status !== 'PENDING_PAYMENT')
      throw new BadRequestException('Order is not awaiting payment');
    this.store.update('payments', payment.id, { status: 'SUCCEEDED' });
    this.store.update('orders', order.id, {
      status: 'PAID',
      paymentMethod: payment.provider,
      paymentStatus: 'PAID',
      paidAt: new Date().toISOString(),
    });
    this.store.notify(
      String(order.customerId),
      'PAYMENT_SUCCEEDED',
      'Thanh toán thành công',
      { orderId: order.id },
    );
    return this.result('SUCCEEDED');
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
      '<p class="result">Bạn có thể quay lại ứng dụng để kiểm tra đơn hàng.</p>',
    );
  }

  @Get('payments')
  @Paginated('payment.payments')
  list(@Query() query: Record<string, string>) {
    return this.store.list('payments', query);
  }
  @Post('payments/:id/refund')
  refund(@Param('id') id: string, @Body() body: Record<string, unknown>) {
    const payment = this.store.get('payments', id);
    if (payment.status !== 'SUCCEEDED')
      throw new BadRequestException('Only successful payments can be refunded');
    this.store.update('orders', String(payment.orderId), {
      status: 'REFUNDED',
    });
    return this.store.update('payments', id, {
      status: 'REFUNDED',
      refundReason: body.reason,
    });
  }

  @Get('farmer-wallet/:farmerId')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('FARMER', 'ADMIN')
  wallet(@Param('farmerId') farmerId: string) {
    const entries = this.store.list('walletEntries', { farmerId });
    return {
      farmerId,
      balance: entries.reduce((sum, item) => sum + Number(item.amount), 0),
      entries,
      payouts: this.store.list('payouts', { farmerId }),
    };
  }
  @Post('farmer-wallet/payouts')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('FARMER')
  payout(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, ['farmerId', 'amount', 'bankAccount']);
    return this.store.create('payouts', { ...body, status: 'REQUESTED' });
  }
  @Patch('farmer-wallet/payouts/:id')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('ADMIN')
  updatePayout(@Param('id') id: string, @Body() body: Record<string, unknown>) {
    return this.store.update('payouts', id, body);
  }
}
