import { createHmac, randomUUID } from 'node:crypto';
import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';

const extensions = new Map([
  ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'],
  ['image/gif', 'gif'], ['image/avif', 'avif'],
]);
const maxBytes = 5 * 1024 * 1024;

export function mediaOrigin() {
  const bucket = process.env.HOMEFARM_MEDIA_BUCKET;
  const region = process.env.HOMEFARM_MEDIA_REGION;
  if (bucket && region && /^[a-z0-9-]{3,63}$/.test(bucket) && /^[a-z0-9-]+$/.test(region))
    return `https://${bucket}.s3.${region}.amazonaws.com`;
}

export function isPublicFruitImage(url: URL) {
  return url.origin === mediaOrigin() && !url.username && !url.password &&
    !url.search && !url.hash &&
    /^\/public\/media\/[0-9a-f-]{36}\.(jpg|png|webp)$/i.test(url.pathname);
}

export function createMediaUpload(contentType: unknown, size: unknown) {
  const extension = typeof contentType === 'string' && extensions.get(contentType);
  if (!extension || typeof size !== 'number' || !Number.isSafeInteger(size) ||
      size < 1 || size > maxBytes)
    throw new BadRequestException('Chọn ảnh JPEG, PNG, WebP, GIF hoặc AVIF tối đa 5 MB.');

  const origin = mediaOrigin();
  const bucket = process.env.HOMEFARM_MEDIA_BUCKET;
  const region = process.env.HOMEFARM_MEDIA_REGION;
  const accessKey = process.env.AWS_ACCESS_KEY_ID;
  const secret = process.env.AWS_SECRET_ACCESS_KEY;
  const token = process.env.AWS_SESSION_TOKEN;
  if (!origin || !accessKey || !secret)
    throw new ServiceUnavailableException('Chưa cấu hình kho ảnh S3.');

  const now = new Date();
  const timestamp = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = timestamp.slice(0, 8);
  const key = `public/media/${randomUUID()}.${extension}`;
  const fields: Record<string, string> = {
    key,
    'Content-Type': String(contentType),
    'x-amz-algorithm': 'AWS4-HMAC-SHA256',
    'x-amz-credential': `${accessKey}/${day}/${region}/s3/aws4_request`,
    'x-amz-date': timestamp,
    'Cache-Control': 'public, max-age=31536000, immutable',
  };
  if (token) fields['x-amz-security-token'] = token;
  const policy = Buffer.from(JSON.stringify({
    expiration: new Date(now.getTime() + 300_000).toISOString(),
    conditions: [{ bucket }, ...Object.entries(fields).map(([name, value]) => ({ [name]: value })),
      ['content-length-range', 1, maxBytes]],
  })).toString('base64');
  const signingKey = [day, String(region), 's3', 'aws4_request'].reduce(
    (signingKey, value) => createHmac('sha256', signingKey).update(value).digest(),
    Buffer.from(`AWS4${secret}`),
  );
  return {
    uploadUrl: origin,
    url: `${origin}/${key}`,
    fields: {
      ...fields,
      policy,
      'x-amz-signature': createHmac('sha256', signingKey).update(policy).digest('hex'),
    },
  };
}
