import { Paginated } from '../../platform/pagination.js';
import {
  BadRequestException,
  Body,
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
import { publicUser } from '../../platform/domain.js';
import type { Entity } from '../../platform/domain.js';
import { PlatformStore } from '../../platform/platform-store.service.js';
import type { Collection } from '../../platform/platform-store.service.js';

@Controller('admin')
@UseGuards(PortalAuthGuard, RolesGuard, PermissionsGuard)
@Roles('ADMIN', 'SUPER_ADMIN')
export class AdminPortalController {
  constructor(private readonly store: PlatformStore) {}

  @Get('dashboard')
  @RequirePermissions('DASHBOARD_READ')
  dashboard() {
    const users = this.store.list('users');
    const orders = this.store.list('orders');
    const payments = this.store.list('payments');
    return {
      metrics: {
        totalUsers: users.length,
        activeUsers: users.filter((item) => item.status === 'ACTIVE').length,
        partners: this.store.list('partners').length,
        pendingApprovals: this.store.list('approvals', { status: 'PENDING' })
          .length,
        activeOrders: orders.filter(
          (item) =>
            !['COMPLETED', 'CANCELLED', 'REFUNDED'].includes(
              String(item.status),
            ),
        ).length,
        gmv: payments
          .filter((item) => item.status === 'SUCCEEDED')
          .reduce((sum, item) => sum + Number(item.amount), 0),
        openSupportTickets: this.store
          .list('supportTickets')
          .filter(
            (item) => !['RESOLVED', 'CLOSED'].includes(String(item.status)),
          ).length,
      },
      priorities: [
        ...this.store.list('approvals', { status: 'PENDING' }),
        ...this.store.list('payouts', { status: 'REQUESTED' }),
        ...this.store.list('supportTickets', { priority: 'HIGH' }),
      ].slice(0, 10),
    };
  }

  @Get('users')
  @Paginated('admin-portal.users')
  @RequirePermissions('USERS_READ')
  users(@Query() query: Record<string, string>) {
    return this.store.list('users', query).map(publicUser);
  }

  @Get('users/:id')
  @RequirePermissions('USERS_READ')
  user(@Param('id') id: string) {
    const user = this.store.get('users', id);
    return {
      ...publicUser(user),
      orders: this.store.list('orders', { customerId: id }),
      farms: this.store.list('farms', { farmerId: id }),
    };
  }

  @Post('users')
  @RequirePermissions('USERS_WRITE')
  createUser(
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    this.store.requireFields(body, ['name', 'email', 'role']);
    if (['ADMIN', 'SUPER_ADMIN'].includes(String(body.role))) {
      throw new BadRequestException(
        'Admin accounts can only be created by Super Admin',
      );
    }
    const user = this.store.create('users', {
      ...body,
      status: body.status ?? 'ACTIVE',
    });
    this.store.audit(actor.id, 'CREATE', 'USER', user.id, { role: user.role });
    return publicUser(user);
  }

  @Patch('users/:id')
  @RequirePermissions('USERS_WRITE')
  updateUser(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    const current = this.store.get('users', id);
    if (['ADMIN', 'SUPER_ADMIN'].includes(String(current.role))) {
      throw new BadRequestException(
        'Admin accounts can only be managed by Super Admin',
      );
    }
    if (['ADMIN', 'SUPER_ADMIN'].includes(String(body.role))) {
      throw new BadRequestException('Cannot promote a user to Admin here');
    }
    const user = this.store.update('users', id, body);
    this.store.audit(actor.id, 'UPDATE', 'USER', id, body);
    return publicUser(user);
  }

  @Get('partners')
  @Paginated('admin-portal.partners')
  @RequirePermissions('PARTNERS_READ')
  partners(@Query() query: Record<string, string>) {
    return this.store.list('partners', query);
  }

  @Post('partners')
  @RequirePermissions('PARTNERS_WRITE')
  createPartner(
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    this.store.requireFields(body, ['name', 'type', 'ownerId', 'region']);
    const partner = this.store.create('partners', {
      ...body,
      status: 'PENDING_APPROVAL',
    });
    const approval = this.store.create('approvals', {
      type: 'PARTNER',
      resourceId: partner.id,
      submittedBy: actor.id,
      status: 'PENDING',
    });
    this.store.audit(actor.id, 'CREATE', 'PARTNER', partner.id);
    return { partner, approval };
  }

  @Patch('partners/:id')
  @RequirePermissions('PARTNERS_WRITE')
  updatePartner(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    const partner = this.store.update('partners', id, body);
    this.store.audit(actor.id, 'UPDATE', 'PARTNER', id, body);
    return partner;
  }

  @Get('approvals')
  @Paginated('admin-portal.approvals')
  @RequirePermissions('APPROVALS_MANAGE')
  approvals(@Query() query: Record<string, string>) {
    return this.store.list('approvals', query);
  }

  @Post('approvals')
  @RequirePermissions('APPROVALS_MANAGE')
  createApproval(
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    this.store.requireFields(body, ['type', 'resourceId']);
    return this.store.create('approvals', {
      ...body,
      submittedBy: actor.id,
      status: 'PENDING',
    });
  }

  @Patch('approvals/:id/decision')
  @RequirePermissions('APPROVALS_MANAGE')
  decide(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    this.store.requireFields(body, ['decision']);
    const approval = this.store.update('approvals', id, {
      status: body.decision,
      decisionNote: body.note,
      decidedBy: actor.id,
      decidedAt: new Date().toISOString(),
    });
    this.applyApprovalDecision(approval);
    this.store.audit(actor.id, String(body.decision), 'APPROVAL', id, {
      resourceId: approval.resourceId,
    });
    return approval;
  }

  @Get('orders')
  @Paginated('admin-portal.orders')
  @RequirePermissions('ORDERS_READ')
  orders(@Query() query: Record<string, string>) {
    return this.store.list('orders', query);
  }

  @Get('orders/:id')
  @RequirePermissions('ORDERS_READ')
  order(@Param('id') id: string) {
    const order = this.store.get('orders', id);
    return {
      ...order,
      payments: this.store.list('payments', { orderId: id }),
      contract: this.store.findOne('contracts', (item) => item.orderId === id),
      shipment: this.store.findOne('shipments', (item) => item.orderId === id),
    };
  }

  @Patch('orders/:id/intervene')
  @RequirePermissions('ORDERS_WRITE')
  intervene(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    this.store.requireFields(body, ['status', 'reason']);
    const order = this.store.update('orders', id, {
      status: body.status,
      interventionReason: body.reason,
      intervenedBy: actor.id,
    });
    this.store.audit(actor.id, 'INTERVENE', 'ORDER', id, body);
    return order;
  }

  @Get('subscriptions')
  @Paginated('admin-portal.subscriptions')
  @RequirePermissions('PLANS_MANAGE')
  plans() {
    return this.store.list('plans');
  }

  @Post('subscriptions')
  @RequirePermissions('PLANS_MANAGE')
  createPlan(
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    this.store.requireFields(body, [
      'name',
      'type',
      'durationMonths',
      'priceMultiplier',
    ]);
    const plan = this.store.create('plans', { ...body, status: 'DRAFT' });
    this.store.audit(actor.id, 'CREATE', 'PLAN', plan.id);
    return plan;
  }

  @Patch('subscriptions/:id')
  @RequirePermissions('PLANS_MANAGE')
  updatePlan(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    const plan = this.store.update('plans', id, body);
    this.store.audit(actor.id, 'UPDATE', 'PLAN', id, body);
    return plan;
  }

  @Get('compliance')
  @RequirePermissions('COMPLIANCE_MANAGE')
  compliance(@Query() query: Record<string, string>) {
    return {
      qualityChecks: this.store.list('qualityChecks', query),
      certifications: this.store.list('certifications', query),
      heldHarvests: this.store.list('harvests', { status: 'QA_FAILED' }),
    };
  }

  @Post('compliance/inspections')
  @RequirePermissions('COMPLIANCE_MANAGE')
  createInspection(
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    this.store.requireFields(body, ['harvestId', 'inspectorId']);
    const check = this.store.create('qualityChecks', {
      ...body,
      status: 'REQUESTED',
      requestedBy: actor.id,
    });
    this.store.audit(actor.id, 'CREATE', 'QUALITY_CHECK', check.id);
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
    const check = this.store.update('qualityChecks', id, {
      ...body,
      status: 'CONFIRMED',
      confirmedBy: actor.id,
    });
    this.store.update('harvests', String(check.harvestId), {
      status: body.result === 'PASSED' ? 'QA_PASSED' : 'QA_FAILED',
    });
    this.store.audit(actor.id, 'CONFIRM', 'QUALITY_CHECK', id, body);
    return check;
  }

  @Get('finance')
  @RequirePermissions('FINANCE_MANAGE')
  finance() {
    const payments = this.store.list('payments');
    const entries = this.store.list('walletEntries');
    return {
      payments,
      payouts: this.store.list('payouts'),
      gmv: payments
        .filter((item) => item.status === 'SUCCEEDED')
        .reduce((sum, item) => sum + Number(item.amount), 0),
      platformRevenue: entries
        .filter((item) => item.type === 'PLATFORM_FEE')
        .reduce((sum, item) => sum + Number(item.amount), 0),
      pendingPayoutAmount: this.store
        .list('payouts', { status: 'REQUESTED' })
        .reduce((sum, item) => sum + Number(item.amount), 0),
    };
  }

  @Patch('finance/payouts/:id/decision')
  @RequirePermissions('FINANCE_MANAGE')
  decidePayout(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    this.store.requireFields(body, ['decision']);
    const payout = this.store.update('payouts', id, {
      status: body.decision,
      decisionNote: body.note,
      decidedBy: actor.id,
    });
    this.store.audit(actor.id, String(body.decision), 'PAYOUT', id, body);
    return payout;
  }

  @Get('revenue')
  @RequirePermissions('REVENUE_MANAGE')
  revenue() {
    return {
      campaigns: this.store.list('campaigns'),
      plans: this.store.list('plans'),
      marketListings: this.store.list('marketListings'),
    };
  }

  @Post('revenue/campaigns')
  @RequirePermissions('REVENUE_MANAGE')
  createCampaign(
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    this.store.requireFields(body, ['name', 'placement', 'startsAt', 'endsAt']);
    const campaign = this.store.create('campaigns', {
      ...body,
      status: 'DRAFT',
    });
    this.store.audit(actor.id, 'CREATE', 'CAMPAIGN', campaign.id);
    return campaign;
  }

  @Patch('revenue/campaigns/:id')
  @RequirePermissions('REVENUE_MANAGE')
  updateCampaign(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    const campaign = this.store.update('campaigns', id, body);
    this.store.audit(actor.id, 'UPDATE', 'CAMPAIGN', id, body);
    return campaign;
  }

  @Get('support')
  @Paginated('admin-portal.support')
  @RequirePermissions('SUPPORT_MANAGE')
  tickets(@Query() query: Record<string, string>) {
    return this.store.list('supportTickets', query);
  }

  @Post('support')
  @RequirePermissions('SUPPORT_MANAGE')
  createTicket(
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    this.store.requireFields(body, ['subject', 'requesterId', 'priority']);
    const ticket = this.store.create('supportTickets', {
      ...body,
      status: 'OPEN',
      createdBy: actor.id,
    });
    this.store.audit(actor.id, 'CREATE', 'SUPPORT_TICKET', ticket.id);
    return ticket;
  }

  @Patch('support/:id')
  @RequirePermissions('SUPPORT_MANAGE')
  updateTicket(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    const ticket = this.store.update('supportTickets', id, body);
    this.store.audit(actor.id, 'UPDATE', 'SUPPORT_TICKET', id, body);
    return ticket;
  }

  @Get('analytics')
  @RequirePermissions('ANALYTICS_READ')
  analytics() {
    const orders = this.store.list('orders');
    const completed = orders.filter((item) => item.status === 'COMPLETED');
    const reviews = this.store.list('reviews');
    const promoters = reviews.filter(
      (item) => Number(item.npsScore) >= 9,
    ).length;
    const detractors = reviews.filter(
      (item) => Number(item.npsScore) <= 6,
    ).length;
    return {
      subscriptions: this.store.list('contracts', { status: 'ACTIVE' }).length,
      completionRate: orders.length ? completed.length / orders.length : 0,
      averageRating: reviews.length
        ? reviews.reduce((sum, item) => sum + Number(item.rating), 0) /
          reviews.length
        : 0,
      nps: reviews.length
        ? ((promoters - detractors) / reviews.length) * 100
        : 0,
      diaryUpdateCount: this.store.list('diaries').length,
      passedQualityChecks: this.store.list('qualityChecks', {
        result: 'PASSED',
      }).length,
    };
  }

  @Get('settings')
  @RequirePermissions('SETTINGS_MANAGE')
  settings() {
    return this.store.get('settings', 'platform-settings');
  }

  @Patch('settings')
  @RequirePermissions('SETTINGS_MANAGE')
  updateSettings(
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    const settings = this.store.update('settings', 'platform-settings', body);
    this.store.audit(actor.id, 'UPDATE', 'SETTINGS', settings.id, body);
    return settings;
  }

  @Get('audit-logs')
  @Paginated('admin-portal.audit-logs')
  @RequirePermissions('AUDIT_READ')
  auditLogs(@Query() query: Record<string, string>) {
    return this.store.list('auditLogs', query);
  }

  private applyApprovalDecision(approval: Entity) {
    const status = approval.status === 'APPROVED' ? 'ACTIVE' : 'REJECTED';
    if (
      approval.type === 'FARMER_REGISTRATION' &&
      typeof approval.resourceId === 'string'
    ) {
      this.store.update('users', approval.resourceId, { status });
      if (typeof approval.partnerId === 'string') {
        this.store.update('partners', approval.partnerId, { status });
        if (status === 'ACTIVE') {
          const partner = this.store.get('partners', approval.partnerId);
          this.store.create('farms', {
            name: partner.name,
            region: partner.region,
            certifications: partner.certifications ?? [],
            farmerId: approval.resourceId,
            partnerId: partner.id,
            status: 'ACTIVE',
          });
        }
      }
      return;
    }
    const collectionByType: Record<string, Collection> = {
      PARTNER: 'partners',
      PLOT: 'plots',
      LIVESTREAM: 'liveStreams',
      PLAN: 'plans',
    };
    const collection = collectionByType[String(approval.type)];
    if (collection && typeof approval.resourceId === 'string') {
      this.store.update(collection, approval.resourceId, { status });
    }
  }
}
