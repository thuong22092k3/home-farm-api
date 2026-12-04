import {
  createHash,
  createHmac,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from 'node:crypto';
import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

const issuer = 'home-farm-api';
const audience = 'home-farm';
const jwtHeader = Buffer.from(
  JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
).toString('base64url');
const accessLifetime = 15 * 60;
export const refreshLifetime = 7 * 24 * 60 * 60 * 1000;

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) => {
    scrypt(
      password,
      salt,
      64,
      { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, key) => {
        if (error) reject(error);
        else resolve(key);
      },
    );
  });

export const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');

export const newRefreshToken = () => randomBytes(32).toString('base64url');

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string) {
  if (!stored.startsWith('scrypt$'))
    return timingSafeEqual(
      Buffer.from(digest(password)),
      Buffer.from(digest(stored)),
    );

  const [, salt, key] = stored.split('$');
  if (!/^[a-f0-9]{32}$/.test(salt ?? '') || !/^[a-f0-9]{128}$/.test(key ?? ''))
    return false;
  return timingSafeEqual(
    await derive(password, Buffer.from(salt, 'hex')),
    Buffer.from(key, 'hex'),
  );
}

function signingKey() {
  const key = process.env.AUTH_JWT_SECRET;
  if (!key || Buffer.byteLength(key) < 32)
    throw new ServiceUnavailableException('Authentication is not configured');
  return key;
}

function sign(value: string, key: string) {
  return createHmac('sha256', key).update(value).digest();
}

export function issueAccessToken(userId: string) {
  const now = Math.floor(Date.now() / 1000);
  const claims = Buffer.from(
    JSON.stringify({
      sub: userId,
      iss: issuer,
      aud: audience,
      tokenType: 'access',
      iat: now,
      exp: now + accessLifetime,
    }),
  ).toString('base64url');
  const unsigned = `${jwtHeader}.${claims}`;
  return `${unsigned}.${sign(unsigned, signingKey()).toString('base64url')}`;
}

export function authenticatedUserId(token: string) {
  const key = signingKey();
  try {
    const [header, claims, signature, extra] = token.split('.');
    if (
      extra !== undefined ||
      header !== jwtHeader ||
      !claims ||
      !signature ||
      !/^[A-Za-z0-9_-]{43}$/.test(signature)
    )
      throw new Error();
    const supplied = Buffer.from(signature, 'base64url');
    if (!timingSafeEqual(supplied, sign(`${header}.${claims}`, key)))
      throw new Error();
    const { sub, iss, aud, tokenType, iat, exp } = JSON.parse(
      Buffer.from(claims, 'base64url').toString(),
    );
    const now = Math.floor(Date.now() / 1000);
    if (
      iss !== issuer ||
      aud !== audience ||
      tokenType !== 'access' ||
      typeof sub !== 'string' ||
      !sub ||
      !Number.isSafeInteger(iat) ||
      !Number.isSafeInteger(exp) ||
      iat > now ||
      exp <= now
    )
      throw new Error();
    return sub;
  } catch {
    throw new UnauthorizedException('Invalid or expired access token');
  }
}
