import { PlatformPostgres } from '../src/platform/platform-postgres.service.js';
import { PlatformStore } from '../src/platform/platform-store.service.js';

const postgres = new PlatformPostgres();
try {
  await new PlatformStore(postgres).seedCatalog();
  console.log('Catalog seed complete');
} finally {
  await postgres.onApplicationShutdown();
}
