import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  BadGatewayException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

const gateway = 'https://test-payment.momo.vn';

function config() {
  const {
    MOMO_PARTNER_CODE: partnerCode,
    MOMO_ACCESS_KEY: accessKey,
    MOMO_SECRET_KEY: secretKey,
  } = process.env;
  if (!partnerCode || !accessKey || !secretKey)
    throw new ServiceUnavailableException(
      'MoMo sandbox credentials are incomplete',
    );
  return { partnerCode, accessKey, secretKey };
}

function sign(
  secret: string,
  accessKey: string,
  fields: Record<string, unknown>,
  names: string[],
) {
  const data = names.map((name) => {
    const value = fields[name];
    if (typeof value !== 'string' && typeof value !== 'number')
      throw new UnauthorizedException('Invalid MoMo signature fields');
    return `${name}=${value}`;
  });
  return createHmac('sha256', secret)
    .update([`accessKey=${accessKey}`, ...data].join('&'))
    .digest('hex');
}

export async function createMomoCheckout(id: string, amount: number) {
  const { partnerCode, accessKey, secretKey } = config();
  const origin = process.env.MOMO_API_ORIGIN;
  const redirectUrl = process.env.MOMO_RETURN_URL;
  if (!origin?.startsWith('https://') || !redirectUrl?.startsWith('https://'))
    throw new ServiceUnavailableException(
      'Configure HTTPS MoMo API origin and return URL',
    );
  const payload = {
    partnerCode,
    amount,
    orderId: id,
    requestId: id,
    orderInfo: 'Home Farm sandbox',
    extraData: '',
    redirectUrl,
    ipnUrl: new URL('/api/v1/payments/momo/ipn', origin).href,
    requestType: 'captureWallet',
    autoCapture: true,
    lang: 'vi',
  };
  const signature = sign(secretKey, accessKey, payload, [
    'amount',
    'extraData',
    'ipnUrl',
    'orderId',
    'orderInfo',
    'partnerCode',
    'redirectUrl',
    'requestId',
    'requestType',
  ]);
  try {
    const response = await fetch(`${gateway}/v2/gateway/api/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, signature }),
      signal: AbortSignal.timeout(30_000),
    });
    const result = (await response.json()) as {
      resultCode?: number;
      payUrl?: string;
    };
    if (
      response.ok &&
      result.resultCode === 0 &&
      result.payUrl &&
      new URL(result.payUrl).origin === gateway
    )
      return result.payUrl;
    throw new BadGatewayException(
      `MoMo sandbox rejected checkout (resultCode: ${result.resultCode ?? 'unknown'})`,
    );
  } catch (error) {
    if (error instanceof BadGatewayException) throw error;
    throw new BadGatewayException('Could not reach MoMo sandbox');
  }
}

export async function confirmSharedMomoPayment(
  id: string,
  amount: number,
  transId: unknown,
) {
  const { partnerCode, accessKey, secretKey } = config();
  if (partnerCode !== 'MOMO') return true;

  // A signature using shared sample credentials cannot establish who sent the IPN.
  const payload = { orderId: id, partnerCode, requestId: id };
  const signature = sign(secretKey, accessKey, payload, [
    'orderId',
    'partnerCode',
    'requestId',
  ]);
  try {
    const response = await fetch(`${gateway}/v2/gateway/api/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, signature, lang: 'vi' }),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error('MoMo status query failed');
    const result = (await response.json()) as Record<string, unknown>;
    return (
      result.resultCode === 0 &&
      result.partnerCode === partnerCode &&
      result.orderId === id &&
      result.amount === amount &&
      typeof result.transId === 'number' &&
      result.transId > 0 &&
      result.transId === transId
    );
  } catch {
    throw new BadGatewayException(
      'Could not confirm transaction with MoMo sandbox',
    );
  }
}

export function verifyMomoNotification(body: Record<string, unknown>) {
  const { partnerCode, accessKey, secretKey } = config();
  const supplied = body.signature;
  if (
    body.partnerCode !== partnerCode ||
    typeof supplied !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(supplied)
  )
    throw new UnauthorizedException('Invalid MoMo notification');
  const expected = sign(secretKey, accessKey, body, [
    'amount',
    'extraData',
    'message',
    'orderId',
    'orderInfo',
    'orderType',
    'partnerCode',
    'payType',
    'requestId',
    'responseTime',
    'resultCode',
    'transId',
  ]);
  if (
    !timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(supplied, 'hex'))
  )
    throw new UnauthorizedException('Invalid MoMo signature');
}
