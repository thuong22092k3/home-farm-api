import { execFile } from 'node:child_process';
import { resolve } from 'node:path';

const maxBytes = 10 * 1024 * 1024;
export const fruitModel = 'CITDET YOLO11m';

export async function countDiaryFruit(mediaUrls: unknown, crop: unknown) {
  const model = process.env.FRUIT_COUNT_MODEL_PATH;
  const origin = process.env.FRUIT_COUNT_MEDIA_ORIGIN;
  if (!model || !origin || !Array.isArray(mediaUrls)) return;

  const cropName = String(crop ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  if (!/\b(cam|quyt|chanh|buoi|citrus|orange|mandarin|lemon|lime|pomelo|grapefruit)\b/.test(cropName)) return;

  const image = mediaUrls.find((value): value is string => {
    if (typeof value !== 'string' || !URL.canParse(value)) return false;
    const url = new URL(value);
    return url.origin === origin &&
      url.pathname === '/api/journal-media' &&
      /\.(?:jpe?g|png|webp)$/i.test(url.searchParams.get('image') ?? '');
  });
  if (!image) return;

  try {
    const signal = AbortSignal.timeout(8000);
    let response = await fetch(image, { redirect: 'manual', signal });
    const location = response.headers.get('location');
    if (response.status === 307 && location) {
      const target = new URL(location);
      const bucket = process.env.HOMEFARM_MEDIA_BUCKET ?? 'homefarm-demo';
      const region = process.env.HOMEFARM_MEDIA_REGION ?? 'ap-southeast-1';
      const object = `/demo/journal/${new URL(image).searchParams.get('image')}`;
      const virtualHosts = [`${bucket}.s3.amazonaws.com`, `${bucket}.s3.${region}.amazonaws.com`];
      const regionalHost = `s3.${region}.amazonaws.com`;
      const matchingObject =
        (virtualHosts.includes(target.host) && target.pathname === object) ||
        (target.host === regionalHost && target.pathname === `/${bucket}${object}`);
      if (target.protocol !== 'https:' || !matchingObject) {
        throw new Error('Unexpected diary storage location');
      }
      await response.body?.cancel();
      response = await fetch(target, { redirect: 'error', signal });
    }
    if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('image/')) {
      throw new Error('Cannot read diary image');
    }

    const chunks: Uint8Array[] = [];
    const reader = response.body.getReader();
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error('Diary image too large');
      }
      chunks.push(value);
    }

    const fruitCount = await new Promise<number>((resolveCount, reject) => {
      const child = execFile(
        process.env.FRUIT_COUNT_PYTHON || 'python3',
        [resolve('scripts/count-fruit.py'), model],
        { timeout: 15000, maxBuffer: 64 * 1024 },
        (error, stdout) => {
          if (error) return reject(error);
          const count = Number(stdout.trim());
          if (!stdout.trim() || !Number.isSafeInteger(count) || count < 0) {
            return reject(new Error('Invalid fruit count'));
          }
          resolveCount(count);
        },
      );
      child.stdin?.on('error', reject);
      child.stdin?.end(Buffer.concat(chunks));
    });
    return { aiAnalysisStatus: 'COMPLETED', fruitCount, model: fruitModel, fruitCountImageUrl: image };
  } catch {
    return { aiAnalysisStatus: 'FAILED' };
  }
}
