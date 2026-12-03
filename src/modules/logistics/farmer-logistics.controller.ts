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
import type { Entity } from '../../platform/domain.js';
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
    if (previous?.farmerId === farmer.id) return previous;
    if (!['CONFIRMED', 'GROWING'].includes(String(order.status)))
      throw new BadRequestException('Đơn chưa sẵn sàng thu hoạch.');
    const actualYieldKg = body.actualYieldKg;
    if (
      typeof actualYieldKg !== 'number' ||
      !Number.isFinite(actualYieldKg) ||
      actualYieldKg <= 0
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
    const harvest = this.store.create('harvests', {
      orderId: order.id,
      plotId: order.plotId,
      actualYieldKg,
      imageUrls: [...new Set(imageUrls)],
      ...(typeof note === 'string' && note.trim() ? { note: note.trim() } : {}),
      farmerId: farmer.id,
      status: 'AWAITING_QA',
      harvestedAt: body.harvestedAt ?? new Date().toISOString(),
    });
    this.store.update('orders', order.id, {
      status: 'HARVESTED',
      harvestId: harvest.id,
    });
    return harvest;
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
