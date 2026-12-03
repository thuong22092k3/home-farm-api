import {
  Body,
  BadRequestException,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../../platform/auth/current-user.decorator.js';
import { PortalAuthGuard } from '../../platform/auth/portal-auth.guard.js';
import { PermissionsGuard } from '../../platform/auth/permissions.guard.js';
import { RequirePermissions } from '../../platform/auth/permissions.decorator.js';
import { Roles } from '../../platform/auth/roles.decorator.js';
import { RolesGuard } from '../../platform/auth/roles.guard.js';
import type { Entity } from '../../platform/domain.js';
import { PlatformStore } from '../../platform/platform-store.service.js';

@Controller('admin')
@UseGuards(PortalAuthGuard, RolesGuard, PermissionsGuard)
@Roles('ADMIN', 'SUPER_ADMIN')
export class AdminLogisticsController {
  constructor(private readonly store: PlatformStore) {}

  @Get('compliance')
  @RequirePermissions('COMPLIANCE_MANAGE')
  compliance(@Query() query: Record<string, string>) {
    const checks = this.store.list('qualityChecks', query);
    const harvests = this.store.list('harvests').map((harvest) => {
      const order = this.store.findOne('orders', (item) => item.id === harvest.orderId);
      const plotId = harvest.plotId ?? order?.plotId;
      const plot = this.store.findOne('plots', (item) => item.id === plotId);
      const farm = plot && this.store.findOne('farms', (item) => item.id === plot.farmId);
      const farmer = this.store.findOne('users', (item) => item.id === (harvest.farmerId ?? farm?.farmerId));
      return {
        ...harvest,
        status: harvest.status,
        plotName: plot?.name ?? plot?.cropType,
        farmName: farm?.name,
        farmRegion: farm?.region,
        farmerName: farmer?.name,
        inspectionId: checks.find((check) => check.harvestId === harvest.id && check.status === 'REQUESTED')?.id,
      };
    });
    const harvestById = new Map(harvests.map((harvest) => [harvest.id, harvest]));
    return {
      qualityChecks: checks.map((check) => ({
        ...check,
        harvest: harvestById.get(String(check.harvestId)),
        inspectorName: this.store.findOne('users', (item) => item.id === check.inspectorId)?.name,
      })),
      certifications: this.store.list('certifications', query),
      heldHarvests: harvests.filter((harvest) => harvest.status === 'QA_FAILED'),
      pendingHarvests: harvests.filter((harvest) => harvest.status === 'AWAITING_QA'),
    };
  }

  @Post('compliance/inspections')
  @RequirePermissions('COMPLIANCE_MANAGE')
  createInspection(
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    this.store.requireFields(body, ['harvestId', 'inspectorId']);
    const harvest = this.store.get('harvests', String(body.harvestId));
    if (harvest.status !== 'AWAITING_QA' && harvest.status !== 'QA_FAILED')
      throw new BadRequestException('Đợt thu hoạch chưa cần phiếu kiểm định mới.');
    const existing = this.store.findOne('qualityChecks', (check) =>
      check.harvestId === harvest.id && check.status === 'REQUESTED',
    );
    if (existing) return existing;
    const check = this.store.create('qualityChecks', {
      ...body,
      status: 'REQUESTED',
      requestedBy: actor.id,
    });
    this.store.audit(actor.id, 'CREATE', 'QUALITY_CHECK', check.id);
    if (harvest.status === 'QA_FAILED')
      this.store.update('harvests', harvest.id, { status: 'AWAITING_QA' });
    return check;
  }

  @Patch('compliance/inspections/:id/confirm')
  @RequirePermissions('COMPLIANCE_MANAGE')
  confirmInspection(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    this.store.requireFields(body, ['result']);
    if (body.result !== 'PASSED' && body.result !== 'FAILED')
      throw new BadRequestException('Kết quả kiểm định phải là đạt hoặc không đạt.');
    const existing = this.store.get('qualityChecks', id);
    if (existing.status === 'CONFIRMED') {
      if (existing.result === body.result) return existing;
      throw new BadRequestException('Phiếu đã có kết quả kiểm định.');
    }
    const harvest = this.store.get('harvests', String(existing.harvestId));
    if (harvest.status !== 'AWAITING_QA')
      throw new BadRequestException('Đợt thu hoạch không còn chờ kiểm định.');
    const check = this.store.update('qualityChecks', id, {
      result: body.result,
      ...(typeof body.note === 'string' ? { note: body.note } : {}),
      status: 'CONFIRMED',
      confirmedBy: actor.id,
    });
    this.store.update('harvests', String(check.harvestId), {
      status: body.result === 'PASSED' ? 'QA_PASSED' : 'QA_FAILED',
    });
    this.store.audit(actor.id, 'CONFIRM', 'QUALITY_CHECK', id, body);
    return check;
  }
}
