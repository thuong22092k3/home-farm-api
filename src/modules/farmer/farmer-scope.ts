import { ForbiddenException } from '@nestjs/common';
import type { PlatformStore } from '../../platform/platform-store.service.js';

export abstract class FarmerScope {
  constructor(protected readonly store: PlatformStore) {}

  protected farmerFarms(farmerId: string) {
    return this.store.list('farms', { farmerId });
  }

  protected farmerPlots(farmerId: string) {
    const farmIds = new Set(this.farmerFarms(farmerId).map((item) => item.id));
    return this.store
      .list('plots')
      .filter((item) => farmIds.has(String(item.farmId)));
  }

  protected assertOwnsFarm(farmerId: string, farmId: string) {
    const farm = this.store.get('farms', farmId);
    if (farm.farmerId !== farmerId)
      throw new ForbiddenException('Farm does not belong to this farmer');
  }

  protected assertOwnsPlot(farmerId: string, plotId: string) {
    const plot = this.store.get('plots', plotId);
    this.assertOwnsFarm(farmerId, String(plot.farmId));
  }
}
