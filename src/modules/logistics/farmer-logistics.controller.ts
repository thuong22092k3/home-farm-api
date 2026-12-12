import { createShipment } from './create-shipment.js';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../../platform/auth/current-user.decorator.js';
import { PortalAuthGuard } from '../../platform/auth/portal-auth.guard.js';
import { Roles } from '../../platform/auth/roles.decorator.js';
import { RolesGuard } from '../../platform/auth/roles.guard.js';
import { type Entity, orderJournalPlotId } from '../../platform/domain.js';
import { PlatformStore } from '../../platform/platform-store.service.js';

import { FarmerScope } from '../farmer/farmer-scope.js';

@Controller('farmer')
@UseGuards(PortalAuthGuard, RolesGuard)
@Roles('FARMER')
export class FarmerLogisticsController extends FarmerScope {
  constructor(store: PlatformStore) {
    super(store);
  }

  @Get('harvests')
  harvests(@CurrentUser() farmer: Entity) {
    const harvests = this.store
      .list('harvests')
      .filter((harvest) => harvest.farmerId === farmer.id);
    const harvestIds = new Set(harvests.map((harvest) => harvest.id));
    const plots = new Map(
      this.farmerPlots(farmer.id).map((plot) => [plot.id, plot]),
    );
    return {
      harvests: harvests.map((harvest) => {
        const order = this.store.findOne(
          'orders',
          (item) => item.id === harvest.orderId,
        );
        const plot = plots.get(String(harvest.plotId ?? order?.plotId));
        return {
          ...harvest,
          shipmentId: order?.shipmentId,
          orderStatus: order?.status,
          orderCode: order?.orderCode ?? order?.code,
          plotName: plot?.name ?? plot?.cropType,
        };
      }),
      qualityChecks: this.store
        .list('qualityChecks')
        .filter((check) => harvestIds.has(String(check.harvestId))),
      upcomingPlots: [...plots.values()].filter(
        (plot) => plot.expectedHarvestAt,
      ),
    };
  }

  @Post('harvests')
  createHarvest(
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    this.store.requireFields(body, ['orderId', 'actualYieldKg']);
    const order = this.store.get('orders', String(body.orderId));
    this.assertOwnsPlot(farmer.id, String(order.plotId));
    const previous = this.store.findOne(
      'harvests',
      (item) => item.orderId === order.id,
    );
    if (previous && previous.farmerId !== farmer.id)
      throw new NotFoundException('Không tìm thấy đợt thu hoạch.');
    const { batchId, finalize } = body;
    const groupActual = order.adoptionKind === 'TREE_GROUP'
      ? this.groupActual(order, body.treeHarvests)
      : undefined;
    const actualFruitCount = groupActual?.fruitCount ?? body.actualFruitCount;
    if (batchId !== undefined && (typeof batchId !== 'string' || !/^[a-z0-9-]{16,64}$/i.test(batchId)))
      throw new BadRequestException('Mã đợt thu hoạch không hợp lệ.');
    if (actualFruitCount !== undefined &&
        (typeof actualFruitCount !== 'number' || !Number.isSafeInteger(actualFruitCount) || actualFruitCount < 0 || actualFruitCount > 1_000_000))
      throw new BadRequestException('Nhập số trái thực thu hợp lệ.');
    if (finalize !== undefined && typeof finalize !== 'boolean')
      throw new BadRequestException('Trạng thái chốt thu hoạch không hợp lệ.');
    if ((finalize === false || previous?.status === 'IN_PROGRESS') && (!batchId || actualFruitCount === undefined))
      throw new BadRequestException('Ghi số trái thực thu cho từng đợt.');
    const batches = (previous?.batches ?? []) as { id: string; actualYieldKg: number; actualFruitCount?: number }[];
    if (previous && (!batchId || batches.some((batch) => batch.id === batchId))) return previous;
    if (previous && previous.status !== 'IN_PROGRESS')
      throw new BadRequestException('Đơn đã chốt thu hoạch.');
    if (!['CONFIRMED', 'GROWING', 'READY_TO_HARVEST'].includes(String(order.status)))
      throw new BadRequestException('Đơn chưa sẵn sàng thu hoạch.');
    const actualYieldKg = groupActual?.yieldKg ?? body.actualYieldKg;
    if (
      typeof actualYieldKg !== 'number' ||
      !Number.isFinite(actualYieldKg) ||
      actualYieldKg <= 0 || actualYieldKg > 1_000_000
    )
      throw new BadRequestException('Sản lượng phải lớn hơn 0 kg.');
    const imageUrls = body.imageUrls ?? [];
    if (!Array.isArray(imageUrls) || imageUrls.length > 10 || imageUrls.some(
      (url: unknown) => typeof url !== 'string' || url.length > 2048 ||
        !/^https?:\/\//i.test(url) || !URL.canParse(url),
    )) throw new BadRequestException('Cần tối đa 10 liên kết ảnh hợp lệ.');
    const note = body.note;
    if (note !== undefined && (typeof note !== 'string' || note.length > 2000))
      throw new BadRequestException('Ghi chú thu hoạch tối đa 2.000 ký tự.');
    const date = body.harvestedAt ?? new Date().toISOString();
    if (typeof date !== 'string' || !Number.isFinite(Date.parse(date)))
      throw new BadRequestException('Ngày thu hoạch không hợp lệ.');
    const finished = finalize !== false;
    const nextBatches = typeof batchId === 'string'
      ? [...batches, { id: batchId, actualYieldKg, actualFruitCount, harvestedAt: date, imageUrls, note,
          ...(groupActual ? { treeHarvests: groupActual.rows } : {}) }]
      : [];
    const payload = {
      orderId: order.id,
      plotId: orderJournalPlotId(order),
      actualYieldKg: previous
        ? Math.round((Number(previous.actualYieldKg) + actualYieldKg) * 1000) / 1000
        : actualYieldKg,
      ...(typeof actualFruitCount === 'number' ? { actualFruitCount: Number(previous?.actualFruitCount ?? 0) + actualFruitCount } : {}),
      ...(nextBatches.length ? { batches: nextBatches } : {}),
      imageUrls: [...new Set([...(Array.isArray(previous?.imageUrls) ? previous.imageUrls : []), ...imageUrls])].slice(0, 10),
      ...(typeof note === 'string' && note.trim() ? { note: note.trim() } : {}),
      farmerId: farmer.id,
      status: finished ? 'AWAITING_QA' : 'IN_PROGRESS',
      harvestedAt: date,
    };
    const harvest = previous ? this.store.update('harvests', previous.id, payload) : this.store.create('harvests', payload);
    this.store.update('orders', order.id, {
      ...(finished ? { status: 'HARVESTED' } : {}),
      harvestId: harvest.id,
    });
    this.notifyHarvest(order, finished);
    return harvest;
  }

  private notifyHarvest(order: Entity, finished: boolean) {
    if (typeof order.customerId !== 'string') return;
    this.store.notify(
      order.customerId,
      'HARVEST_UPDATED',
      finished ? 'Nhà vườn đã chốt thu hoạch' : 'Nhà vườn vừa cập nhật một đợt thu hoạch',
      { orderId: order.id },
    );
  }

  private groupActual(order: Entity, value: unknown) {
    const allowed = new Set(Array.isArray(order.adoptedTreeIds) ? order.adoptedTreeIds : []);
    if (!Array.isArray(value) || !value.length || value.length > allowed.size)
      throw new BadRequestException('Ghi thực thu theo các cây trong đơn.');
    const rows = value.map((row) => {
      const { treeId, fruitCount, yieldKg } = row ?? {};
      if (!allowed.delete(treeId) || !Number.isSafeInteger(fruitCount) || fruitCount < 0 || fruitCount > 1_000_000 ||
          typeof yieldKg !== 'number' || !Number.isFinite(yieldKg) || yieldKg < 0 || yieldKg > 1_000_000)
        throw new BadRequestException('Mỗi cây trong đơn cần một số liệu thực thu hợp lệ.');
      return { treeId, fruitCount, yieldKg };
    });
    return {
      rows,
      fruitCount: rows.reduce((sum, row) => sum + row.fruitCount, 0),
      yieldKg: rows.reduce((sum, row) => sum + row.yieldKg, 0),
    };
  }

  @Post('harvests/:id/finalize')
  finalizeHarvest(@Param('id') id: string, @CurrentUser() farmer: Entity) {
    const harvest = this.store.get('harvests', id);
    if (harvest.farmerId !== farmer.id) throw new NotFoundException('Không tìm thấy đợt thu hoạch.');
    const order = this.store.get('orders', String(harvest.orderId));
    this.assertOwnsPlot(farmer.id, String(order.plotId));
    if (harvest.status !== 'IN_PROGRESS') return harvest;
    if (order.harvestId !== id || !['CONFIRMED', 'GROWING', 'READY_TO_HARVEST'].includes(String(order.status)))
      throw new BadRequestException('Đơn chưa sẵn sàng chốt thu hoạch.');
    this.store.update('orders', order.id, { status: 'HARVESTED' });
    const finalized = this.store.update('harvests', id, { status: 'AWAITING_QA' });
    this.notifyHarvest(order, true);
    return finalized;
  }

  @Patch('harvests/:id/progress')
  updateProgress(
    @Param('id') id: string,
    @Body('step') step: unknown,
    @CurrentUser() farmer: Entity,
  ) {
    const harvest = this.store.get('harvests', id);
    if (harvest.farmerId !== farmer.id)
      throw new NotFoundException('Không tìm thấy đợt thu hoạch.');
    if (step !== 'PACKED' && step !== 'HANDED_OVER')
      throw new BadRequestException('Bước thu hoạch không hợp lệ.');
    const field = step === 'PACKED' ? 'packedAt' : 'handedOverAt';
    if (step === 'PACKED' && harvest.packedAt) return harvest;
    if (harvest.status !== 'QA_PASSED')
      throw new BadRequestException('Đợt thu hoạch cần đạt kiểm định trước.');
    if (step === 'HANDED_OVER' && !harvest.packedAt)
      throw new BadRequestException(
        'Cần ghi nhận đóng gói trước khi bàn giao.',
      );
    if (step === 'HANDED_OVER') {
      const order = this.store.get('orders', String(harvest.orderId));
      this.assertOwnsPlot(farmer.id, String(order.plotId));
      if (order.status === 'HARVESTED' && !order.shipmentId) {
        const method = order.fulfillmentMethod;
        if (method !== 'HOME_DELIVERY' && method !== 'FARM_PICKUP')
          throw new BadRequestException(
            'Đơn hàng chưa có hình thức nhận hàng.',
          );
        createShipment(this.store, order, { orderId: order.id, method });
      } else if (
        !['FULFILLING', 'COMPLETED'].includes(String(order.status)) ||
        !order.shipmentId
      ) {
        throw new BadRequestException('Đơn hàng chưa sẵn sàng bàn giao.');
      }
    }
    if (harvest[field]) return harvest;
    return this.store.update('harvests', id, {
      [field]: new Date().toISOString(),
    });
  }
}
