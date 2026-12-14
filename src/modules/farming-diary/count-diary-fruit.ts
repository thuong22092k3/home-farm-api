import { createMediaUpload, isPublicFruitImage } from './public-media.js';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';

const maxBytes = 10 * 1024 * 1024;
export const fruitModel = 'CITDET YOLO11m';

export function supportsFruitCount(crop: unknown) {
  const name = String(crop ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
  return /\b(cam|quyt|chanh|buoi|citrus|orange|mandarin|lemon|lime|pomelo|grapefruit)\b/.test(
    name,
  );
}

export function isFruitImage(value: unknown): value is string {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const url = new URL(value);
  return isPublicFruitImage(url) || (
    url.origin === process.env.FRUIT_COUNT_MEDIA_ORIGIN &&
    url.pathname === '/api/journal-media' &&
    /^[0-9a-f-]{36}\.(?:jpg|png|webp)$/i.test(
      url.searchParams.get('image') ?? '',
    )
  );
}

export async function countDiaryFruit(image: string) {
  const model = process.env.FRUIT_COUNT_MODEL_PATH;
  const inferenceUrl = process.env.FRUIT_COUNT_INFERENCE_URL;
  if ((!model && !inferenceUrl) || !isFruitImage(image)) return { aiAnalysisStatus: 'FAILED' };

  try {
    if (inferenceUrl) {
      const secret = process.env.FRUIT_COUNT_INFERENCE_SECRET;
      if (!secret || !isPublicFruitImage(new URL(image))) throw new Error('Invalid online inference configuration or image');
      const response = await fetch(inferenceUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ image }),
        redirect: 'error',
        signal: AbortSignal.timeout(55_000),
      });
      if (!response.ok) throw new Error('Online fruit analysis failed');
      const { fruitCount, annotatedImageUrl, annotatedImageStatus } = await response.json();
      if (!Number.isSafeInteger(fruitCount) || fruitCount < 0 || fruitCount > 100_000)
        throw new Error('Invalid fruit count');
      if (annotatedImageUrl !== undefined &&
          (typeof annotatedImageUrl !== 'string' || !isPublicFruitImage(new URL(annotatedImageUrl))))
        throw new Error('Invalid annotated fruit image');
      return {
        aiAnalysisStatus: 'COMPLETED',
        fruitCount,
        model: fruitModel,
        fruitCountImageUrl: image,
        ...(annotatedImageUrl ? { annotatedImageUrl } : {}),
        ...(!annotatedImageUrl
          ? { annotatedImageStatus: annotatedImageStatus === 'UPLOAD_FAILED' ? 'UPLOAD_FAILED' : 'NOT_RETURNED' }
          : {}),
      };
    }
    if (!model) throw new Error('Missing local model');
    const signal = AbortSignal.timeout(8000);
    let response = await fetch(image, { redirect: 'manual', signal });
    const location = response.headers.get('location');
    if (response.status === 307 && location) {
      const target = new URL(location);
      const bucket = process.env.HOMEFARM_MEDIA_BUCKET ?? 'homefarm-demo';
      const region = process.env.HOMEFARM_MEDIA_REGION ?? 'ap-southeast-1';
      const object = `/demo/journal/${new URL(image).searchParams.get('image')}`;
      const virtualHosts = [
        `${bucket}.s3.amazonaws.com`,
        `${bucket}.s3.${region}.amazonaws.com`,
      ];
      const regionalHost = `s3.${region}.amazonaws.com`;
      const matchingObject =
        (virtualHosts.includes(target.host) && target.pathname === object) ||
        (target.host === regionalHost &&
          target.pathname === `/${bucket}${object}`);
      if (target.protocol !== 'https:' || !matchingObject) {
        throw new Error('Unexpected diary storage location');
      }
      await response.body?.cancel();
      response = await fetch(target, { redirect: 'error', signal });
    }
    if (
      !response.ok ||
      !response.body ||
      !response.headers.get('content-type')?.startsWith('image/')
    ) {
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

    const localResult = await new Promise<{ fruitCount: number; annotatedImageBase64: string }>((resolveCount, reject) => {
      const child = execFile(
        process.env.FRUIT_COUNT_PYTHON || 'python3',
        [resolve('scripts/count-fruit.py'), model],
        { timeout: 15000, maxBuffer: 16 * 1024 * 1024 },
        (error, stdout) => {
          if (error) return reject(error);
          try {
            const result = JSON.parse(stdout.trim()) as { fruitCount?: unknown; annotatedImageBase64?: unknown };
            if (!Number.isSafeInteger(result.fruitCount) || Number(result.fruitCount) < 0 ||
                typeof result.annotatedImageBase64 !== 'string')
              return reject(new Error('Invalid fruit analysis result'));
            resolveCount({ fruitCount: Number(result.fruitCount), annotatedImageBase64: result.annotatedImageBase64 });
          } catch {
            reject(new Error('Invalid fruit analysis result'));
          }
        },
      );
      child.stdin?.on('error', reject);
      child.stdin?.end(Buffer.concat(chunks));
    });
    let annotatedImageUrl: string | undefined;
    let annotatedImageStatus: 'UPLOAD_FAILED' | undefined;
    try {
      const annotatedBytes = Buffer.from(localResult.annotatedImageBase64, 'base64');
      const upload = createMediaUpload('image/jpeg', annotatedBytes.byteLength);
      const form = new FormData();
      for (const [name, value] of Object.entries(upload.fields)) form.append(name, value);
      form.append('file', new Blob([new Uint8Array(annotatedBytes)], { type: 'image/jpeg' }), 'fruit-analysis.jpg');
      const uploaded = await fetch(upload.uploadUrl, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(15_000),
      });
      if (!uploaded.ok) throw new Error('Annotated image upload failed');
      annotatedImageUrl = upload.url;
    } catch {
      annotatedImageStatus = 'UPLOAD_FAILED';
    }
    return {
      aiAnalysisStatus: 'COMPLETED',
      fruitCount: localResult.fruitCount,
      model: fruitModel,
      fruitCountImageUrl: image,
      ...(annotatedImageUrl ? { annotatedImageUrl } : { annotatedImageStatus: annotatedImageStatus ?? 'UPLOAD_FAILED' }),
    };
  } catch {
    return { aiAnalysisStatus: 'FAILED' };
  }
}
