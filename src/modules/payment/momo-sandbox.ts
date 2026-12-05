import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  BadGatewayException,
  GatewayTimeoutException,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

const gateway = 'https://test-payment.momo.vn';
const logger = new Logger('MoMoSandbox');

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
  let response: Response;
  let result: { resultCode?: number; payUrl?: string };
  try {
    response = await fetch(`${gateway}/v2/gateway/api/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, signature }),
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 403)
      throw new BadGatewayException('MoMo Sandbox từ chối kết nối. Chọn VNPay demo hoặc thử lại sau.');
    result = await response.json();
  } catch (error) {
    if (error instanceof BadGatewayException) throw error;
    if (error instanceof Error && error.name === 'TimeoutError') {
      logger.warn('MoMo create request timed out');
      throw new GatewayTimeoutException('MoMo sandbox checkout timed out');
    }
    if (error instanceof SyntaxError) {
      throw new BadGatewayException(
        `MoMo sandbox returned non-JSON (HTTP ${response!.status})`,
      );
    }
    const cause = error instanceof Error ? error.cause : undefined;
    const code =
      cause && typeof cause === 'object' && 'code' in cause
        ? cause.code
        : 'unknown';
    logger.warn(`MoMo create connection or response failed (${code})`);
    throw new BadGatewayException('Could not reach MoMo sandbox');
  }
  const resultCode =
    typeof result?.resultCode === 'number' ? result.resultCode : 'unknown';
  if (!response.ok || resultCode !== 0)
    throw new BadGatewayException(
      `MoMo sandbox rejected checkout (HTTP ${response.status}, resultCode: ${resultCode})`,
    );
  const checkoutUrl =
    typeof result.payUrl === 'string'
      ? URL.canParse(result.payUrl) && new URL(result.payUrl)
      : false;
  if (!checkoutUrl || checkoutUrl.origin !== gateway)
    throw new BadGatewayException(
      'MoMo sandbox returned an invalid checkout URL',
    );
  return checkoutUrl.href;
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

type MomoRefund = { id: string; paymentId: string; amount: number; transId: number };

export async function processMomoRefund(refund: MomoRefund, query: boolean) {
  const { partnerCode, accessKey, secretKey } = config();
  const payload = query
    ? { orderId: refund.paymentId, partnerCode, requestId: randomUUID(), lang: 'vi' }
    : {
        amount: refund.amount, description: 'Home Farm refund', orderId: refund.id,
        partnerCode, requestId: refund.id, transId: refund.transId, lang: 'vi',
      };
  const fields = query
    ? ['orderId', 'partnerCode', 'requestId']
    : ['amount', 'description', 'orderId', 'partnerCode', 'requestId', 'transId'];
  const path = query ? 'query' : 'refund';
  try {
    const response = await fetch(`${gateway}/v2/gateway/api/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, signature: sign(secretKey, accessKey, payload, fields) }),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    const result = await response.json();
    if (!response.ok || !result || result.partnerCode !== partnerCode ||
        result.requestId !== payload.requestId || result.orderId !== payload.orderId)
      return { confirmed: false, httpStatus: response.status };
    const record = query
      ? result.resultCode === 0 && result.transId === refund.transId &&
        Array.isArray(result.refundTrans) && result.refundTrans.find((item: unknown) =>
          typeof item === 'object' && item !== null && 'orderId' in item && item.orderId === refund.id)
      : result;
    return {
      confirmed: Boolean(record && record.resultCode === 0 && record.amount === refund.amount &&
        Number.isSafeInteger(record.transId) && record.transId > 0),
      resultCode: typeof record?.resultCode === 'number' ? record.resultCode : undefined,
    };
  } catch {
    return { confirmed: false };
  }
}
