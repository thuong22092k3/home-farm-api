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
      const claim = randomUUID();
      this.store.update('diaries', diary.id, {
        aiAnalysisStatus: 'PROCESSING',
        analysisClaim: claim,
        analysisLeaseUntil: Date.now() + 60_000,
      });
      return { id: diary.id, image: String(diary.fruitCountImageUrl), claim };
    }, ['diaries']);

    if (!job) return;
    const result = await countDiaryFruit(job.image);

    await this.store.run(() => {
      const diary = this.store.get('diaries', job.id);
      if (diary.analysisClaim !== job.claim) return;
      updateDiaryAnalysis(this.store, job.id, {
        ...result,
        analysisClaim: null,
        analysisLeaseUntil: null,
      });
    }, ['diaries', 'outbox']);
  }
}
