import { PlatformPostgres } from '../platform/platform-postgres.service.js';
import { PlatformStore } from '../platform/platform-store.service.js';

if (process.env.PLATFORM_ALLOW_DEMO_SEED !== 'true')
  throw new Error('Set PLATFORM_ALLOW_DEMO_SEED=true only for a demo database');

const postgres = new PlatformPostgres();
try {
  await new PlatformStore(postgres).seedDemo();
  console.log('Demo records seeded');
} finally {
  await postgres.onApplicationShutdown();
}
