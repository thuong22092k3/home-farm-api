import { createHmac, timingSafeEqual } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';

const defaultGateway = 'https://sandbox.vnpaytest.vn/paymentv2/vpcpay.html';

type VnpayConfig = {
  tmnCode: string;
  hashSecret: string;
  apiOrigin: string;
  frontendReturnUrl: string;
  gateway: string;
};

function config(): VnpayConfig {
  const tmnCode = process.env.VNPAY_TMN_CODE;
  const hashSecret = process.env.VNPAY_HASH_SECRET;
  const apiOrigin = process.env.VNPAY_API_ORIGIN;
  const frontendReturnUrl = process.env.VNPAY_FRONTEND_RETURN_URL;
  const gateway = process.env.VNPAY_URL ?? defaultGateway;
  if (
    !tmnCode ||
    !hashSecret ||
    !apiOrigin?.startsWith('https://') ||
    !frontendReturnUrl?.startsWith('https://') ||
    !URL.canParse(gateway)
  )
    throw new ServiceUnavailableException(
      'VNPay Sandbox credentials or HTTPS callback URLs are incomplete',
    );
  return { tmnCode, hashSecret, apiOrigin, frontendReturnUrl, gateway };
}

function encode(value: string) {
  return encodeURIComponent(value).replace(/%20/g, '+');
}

function signingData(params: Record<string, string>) {
  return Object.entries(params)
    .filter(([, value]) => value !== '')
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${encode(key)}=${encode(value)}`)
    .join('&');
}

function sign(params: Record<string, string>, secret: string) {
  return createHmac('sha512', secret)
    .update(signingData(params), 'utf8')
    .digest('hex');
}

function vnpayDate(value: Date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(value);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}${part('month')}${part('day')}${part('hour')}${part('minute')}${part('second')}`;
}

export function createVnpayCheckout(input: {
  paymentId: string;
  orderId: string;
  amount: number;
  expiresAt: number;
  ipAddress: string;
}) {
  const { tmnCode, hashSecret, apiOrigin, gateway } = config();
  const params: Record<string, string> = {
    vnp_Version: '2.1.0',
    vnp_Command: 'pay',
    vnp_TmnCode: tmnCode,
    vnp_Amount: String(input.amount * 100),
    vnp_CurrCode: 'VND',
    vnp_TxnRef: input.paymentId,
    vnp_OrderInfo: `Thanh toan don hang ${input.orderId}`,
    vnp_OrderType: 'other',
    vnp_Locale: 'vn',
    vnp_ReturnUrl: new URL('/api/v1/payments/vnpay/return', apiOrigin).href,
    vnp_IpAddr: input.ipAddress,
    vnp_CreateDate: vnpayDate(new Date()),
    vnp_ExpireDate: vnpayDate(new Date(input.expiresAt)),
  };
  params.vnp_SecureHash = sign(params, hashSecret);
  return `${gateway}?${signingData(params)}`;
}

export function verifyVnpayCallback(query: Record<string, unknown>) {
  const { tmnCode, hashSecret } = config();
  const supplied = query.vnp_SecureHash;
  const params = Object.fromEntries(
    Object.entries(query)
      .filter(
        ([key, value]) =>
          key !== 'vnp_SecureHash' &&
          key !== 'vnp_SecureHashType' &&
          typeof value === 'string',
      )
      .map(([key, value]) => [key, value as string]),
  );
  if (
    params.vnp_TmnCode !== tmnCode ||
    typeof supplied !== 'string' ||
    !/^[0-9a-f]{128}$/i.test(supplied)
  )
    return false;
  const expected = sign(params, hashSecret);
  return timingSafeEqual(
    Buffer.from(expected, 'hex'),
    Buffer.from(supplied, 'hex'),
  );
}

export function vnpayFrontendReturn(
  orderId: string | undefined,
  result: 'success' | 'failed' | 'invalid',
) {
  const { frontendReturnUrl } = config();
  const url = new URL(frontendReturnUrl);
  if (orderId) url.searchParams.set('orderId', orderId);
  url.searchParams.set('vnpay', result);
  return url.href;
}

