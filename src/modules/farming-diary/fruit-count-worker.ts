import { randomUUID } from 'node:crypto';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PlatformStore } from '../../platform/platform-store.service.js';
import { emit } from '../../platform/events/domain-events.js';
import { countDiaryFruit } from './count-diary-fruit.js';

export function updateDiaryAnalysis(
  store: PlatformStore,
  id: string,
  update: Record<string, unknown>,
) {
  const record = store.update('diaries', id, update);
  if (process.env.HOMEFARM_SPLIT_MODE === 'true')
    emit(store, 'farming.recorded.v1', id, { collection: 'diaries', record });
  return record;
}

@Injectable()
export class FruitCountWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FruitCountWorker.name);
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;

  constructor(private readonly store: PlatformStore) {}

  onModuleInit() {
    if (process.env.FRUIT_COUNT_WORKER !== 'true') return;
    const tick = () => {
      this.running ??= this.processNext()
        .catch((error: unknown) =>
          this.logger.error(
            error instanceof Error ? error.message : 'Fruit analysis failed',
          ),
        )
        .finally(() => {
          this.running = undefined;
        });
    };
    this.timer = setInterval(tick, 3000);
    tick();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }

  async processNext() {
    const job = await this.store.run(() => {
      const diary = this.store.findOne(
        'diaries',
        (entry) =>
          typeof entry.fruitCountImageUrl === 'string' &&
          (entry.aiAnalysisStatus === 'PENDING' ||
            (entry.aiAnalysisStatus === 'PROCESSING' &&
              Number(entry.analysisLeaseUntil) <= Date.now())),
      );
      if (!diary) return;
      return claimFruitAnalysis(this.store, diary.id, String(diary.fruitCountImageUrl));
    }, ['diaries']);

    if (!job) return;
    await finishFruitAnalysis(this.store, job);
  }
}

export function claimFruitAnalysis(store: PlatformStore, id: string, image: string) {
  const claim = randomUUID();
  const diary = store.get('diaries', id);
  const history = Array.isArray(diary.fruitAnalysisHistory)
    ? diary.fruitAnalysisHistory.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    : [];
  const startedAt = new Date().toISOString();
  store.update('diaries', id, {
    aiAnalysisStatus: 'PROCESSING',
    analysisClaim: claim,
    analysisLeaseUntil: Date.now() + 75_000,
    fruitAnalysisId: claim,
    fruitAnalysisHistory: [...history, {
      id: claim,
      imageUrl: image,
      status: 'PROCESSING',
      startedAt,
      fruitCount: null,
      confirmedFruitCount: null,
      annotatedImageUrl: null,
      annotatedImageStatus: null,
    }],
  });
  return { id, image, claim };
}

export async function finishFruitAnalysis(store: PlatformStore, job: ReturnType<typeof claimFruitAnalysis>) {
  const result: Record<string, unknown> = await countDiaryFruit(job.image);
  return store.run(() => {
    const diary = store.get('diaries', job.id);
    if (diary.analysisClaim !== job.claim) return diary;
    const history = Array.isArray(diary.fruitAnalysisHistory)
      ? diary.fruitAnalysisHistory.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
      : [];
    const finishedAt = new Date().toISOString();
    const updatedHistory = history.map((item) => item.id === job.claim
      ? {
          ...item,
          status: String(result.aiAnalysisStatus ?? 'FAILED'),
          ...(typeof result.fruitCount === 'number' ? { fruitCount: result.fruitCount } : {}),
          annotatedImageUrl: typeof result.annotatedImageUrl === 'string' ? result.annotatedImageUrl : null,
          annotatedImageStatus: typeof result.annotatedImageStatus === 'string' ? result.annotatedImageStatus : null,
          finishedAt,
        }
      : item);
    return updateDiaryAnalysis(store, job.id, {
      ...result,
      fruitAnalysisHistory: updatedHistory,
      analysisClaim: null,
      analysisLeaseUntil: null,
    });
  }, ['diaries', 'outbox']);
}
