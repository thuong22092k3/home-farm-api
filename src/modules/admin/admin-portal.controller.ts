import { Paginated } from '../../platform/pagination.js';
import {
  BadRequestException,
  NotFoundException,
  Body,
  Controller,
  Get,
  Header,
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
    return this.store.list('users', { ...query, role: 'CUSTOMER' }).map(publicUser);
  }

  @Get('users/:id')
  @RequirePermissions('USERS_READ')
  user(@Param('id') id: string) {
    const user = this.customerAccount(id);
    return {
      ...publicUser(user),
      orders: this.store.list('orders', { customerId: id }),
      farms: this.store.list('farms', { farmerId: id }),
    };
  }

  @Post('users')
  @RequirePermissions('USERS_WRITE')
  createUser() {
    throw new BadRequestException('Khách hàng và nhà vườn tự đăng ký tài khoản.');
  }

  @Patch('users/:id')
  @RequirePermissions('USERS_WRITE')
  updateUser(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    this.customerAccount(id);
    const changes: Record<string, string> = {};
    for (const [field, maxLength] of [['name', 180], ['phone', 180], ['region', 180], ['address', 240]] as const) {
      const value = body[field];
      if (value === undefined) continue;
      if (typeof value !== 'string' || value.length > maxLength || (field === 'name' && !value.trim()))
        throw new BadRequestException('Thông tin hồ sơ khách hàng không hợp lệ.');
      changes[field] = value.trim();
    }
    if (body.status !== undefined) {
      if (body.status !== 'ACTIVE' && body.status !== 'INACTIVE')
        throw new BadRequestException('Trạng thái tài khoản không hợp lệ.');
      changes.status = body.status;
    }
    if (!Object.keys(changes).length)
      throw new BadRequestException('Chọn thông tin khách hàng cần cập nhật.');
    const user = this.store.update('users', id, changes);
    this.store.audit(actor.id, 'UPDATE', 'USER', id, changes);
    return publicUser(user);
  }

  private customerAccount(id: string) {
    const user = this.store.get('users', id);
    if (user.role !== 'CUSTOMER')
      throw new NotFoundException('Không tìm thấy tài khoản khách hàng.');
    return user;
  }

  @Get('partners')
  @Paginated('admin-portal.partners')
  @RequirePermissions('PARTNERS_READ')
  partners(@Query() query: Record<string, string>) {
    const farms = this.store.list('farms');
    return this.store.list('partners', query).map((partner) => ({
      ...partner,
      farmCount: farms.filter((farm) => farm.partnerId === partner.id ||
        (!farm.partnerId && Boolean(partner.ownerId) && farm.farmerId === partner.ownerId)).length,
    }));
  }

  @Get('partners/owners')
  @RequirePermissions('PARTNERS_WRITE')
  partnerOwners() {
    return this.store.list('users', { role: 'FARMER', status: 'ACTIVE' })
      .map(({ id, name, email }) => ({ id, name, email }));
  }

  @Get('partners/:id')
  @RequirePermissions('PARTNERS_READ')
  partner(@Param('id') id: string) {
    const record = this.store.get('partners', id);
    const owner = this.store.findOne('users', (item) => item.id === record.ownerId);
    return { ...record, ownerName: owner?.name };
  }

  @Post('partners')
  @RequirePermissions('PARTNERS_WRITE')
  createPartner(
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    this.store.requireFields(body, ['name', 'type', 'ownerId', 'region']);
    const owner = this.store.get('users', String(body.ownerId));
    if (owner.role !== 'FARMER' || owner.status !== 'ACTIVE')
      throw new BadRequestException('Chọn tài khoản nhà vườn đang hoạt động.');
    if (!['FARM', 'COOPERATIVE', 'HTX'].includes(String(body.type)))
      throw new BadRequestException('Loại đối tác không hợp lệ.');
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
    return this.store.list('approvals', query).map((item) => this.describeApproval(item));
  }

  @Get('approvals/:id')
  @RequirePermissions('APPROVALS_MANAGE')
  approval(@Param('id') id: string) {
    return this.describeApproval(this.store.get('approvals', id), true);
  }

  private describeApproval(approval: Entity, includeLicense = false) {
    const { licensePhoto, ...summary } = approval;
    const collections: Record<string, Collection> = {
      PLOT: 'plots', PARTNER: 'partners', FARMER_REGISTRATION: 'partners',
      PLAN: 'plans', LIVESTREAM: 'liveStreams',
    };
    const type = String(approval.type);
    const collection = collections[type];
    const resourceId = type === 'FARMER_REGISTRATION' ? approval.partnerId : approval.resourceId;
    const resource = collection && this.store.findOne(collection, (item) => item.id === resourceId);
    const farm = resource && type === 'PLOT'
      ? this.store.findOne('farms', (item) => item.id === resource.farmId)
      : undefined;
    const parent = resource?.parentPlotId && type === 'PLOT'
      ? this.store.findOne('plots', (item) => item.id === resource.parentPlotId && item.farmId === resource.farmId)
      : undefined;
    const partner = type === 'PARTNER' || type === 'FARMER_REGISTRATION'
      ? resource
      : farm?.partnerId
        ? this.store.findOne('partners', (item) => item.id === farm.partnerId)
        : undefined;
    const ownerId = farm?.farmerId ?? partner?.ownerId ??
      (type === 'FARMER_REGISTRATION' ? approval.resourceId : undefined);
    const owner = ownerId
      ? this.store.findOne('users', (item) => item.id === ownerId)
      : undefined;
    const submitter = this.store.findOne('users', (item) => item.id === approval.submittedBy);
    return {
      ...summary,
      ...(includeLicense && type === 'FARMER_REGISTRATION' && licensePhoto ? { licensePhoto } : {}),
      subject: resource ? resource.name ?? resource.cropType ?? resource.title : undefined,
      submitterName: submitter?.name,
      resource: resource ? {
        kind: resource.kind,
        region: farm?.region ?? partner?.region ?? resource.region,
        address: farm?.address ?? partner?.address ?? resource.address,
        ownerName: owner?.name,
        farmName: farm?.name ?? partner?.name,
        ...(type === 'FARMER_REGISTRATION' && partner ? {
          partnerType: partner.type,
          legalName: partner.legalName,
          registrationNumber: partner.registrationNumber,
          businessDescription: partner.businessDescription,
          contactRole: partner.contactRole,
          contactPhone: owner?.phone,
          contactEmail: owner?.email,
          bankName: partner.bankName,
          bankAccountHolder: partner.bankAccountHolder,
          bankAccountLast4: partner.bankAccountLast4,
          policyVersion: partner.policyVersion,
          policiesAcceptedAt: partner.policiesAcceptedAt,
        } : {}),
        parentLotName: parent?.name ?? parent?.cropType,
        season: resource.season,
        price: resource.price,
        expectedHarvestAt: resource.expectedHarvestAt,
        imageUrls: resource.imageUrls ?? (resource.imageUrl ? [resource.imageUrl] : []),
      } : undefined,
    };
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
    if (!['APPROVED', 'REJECTED'].includes(String(body.decision)))
      throw new BadRequestException('Quyết định phê duyệt không hợp lệ.');
    const pending = this.store.get('approvals', id);
    if (pending.status !== 'PENDING')
      throw new BadRequestException('Hồ sơ này đã được xử lý.');
    if (pending.type === 'PLOT') {
      const plot = this.store.get('plots', String(pending.resourceId));
      if (plot.status !== 'PENDING_APPROVAL')
        throw new BadRequestException('Cây hoặc lô hiện không chờ duyệt.');
      if (body.decision === 'APPROVED' && plot.parentPlotId) {
        const lot = this.store.findOne('plots', (item) => item.id === plot.parentPlotId &&
          item.farmId === plot.farmId && item.kind === 'LOT' && item.status === 'AVAILABLE');
        if (!lot) throw new BadRequestException('Lô chứa cây phải đang mở nhận nuôi.');
      }
    }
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
    return this.store.list('orders', query).map((order) => this.describeOrder(order));
  }

  private describeOrder(order: Entity) {
    const plot = this.store.findOne('plots', (item) => item.id === order.plotId);
    const farm = plot && this.store.findOne('farms', (item) => item.id === plot.farmId);
    const customer = this.store.findOne('users', (item) => item.id === order.customerId);
    return {
      ...order,
      cropName: plot?.name ?? plot?.cropType,
      farmName: farm?.name,
      farmRegion: farm?.region,
      customerName: customer?.name,
      imageUrls: plot?.imageUrls ?? (plot?.imageUrl ? [plot.imageUrl] : []),
    };
  }

  @Get('orders/:id')
  @RequirePermissions('ORDERS_READ')
  order(@Param('id') id: string) {
    const order = this.store.get('orders', id);
    return {
      ...this.describeOrder(order),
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
    if (!['APPROVED', 'REJECTED'].includes(String(body.decision)))
      throw new BadRequestException('Quyết định phê duyệt không hợp lệ.');
    if (this.store.get('approvals', id).status !== 'PENDING')
      throw new BadRequestException('Hồ sơ này đã được xử lý.');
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
      platformRevenue: this.store.list('walletEntries')
        .filter((item) => item.type === 'PLATFORM_FEE')
        .reduce((sum, item) => sum + Number(item.amount), 0),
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
    return this.store.list('supportTickets', query).map(({ claimPhoto: _claimPhoto, ...ticket }) => ticket);
  }

  @Get('support/:id')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermissions('SUPPORT_MANAGE')
  ticketDetail(@Param('id') id: string) {
    return this.store.get('supportTickets', id);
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
    if (this.store.get('supportTickets', id).category === 'HARVEST_CLAIM') {
      const { status, resolution } = body;
      if (typeof status !== 'string' || !['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'].includes(status) ||
          (resolution !== undefined && (typeof resolution !== 'string' || resolution.length > 2000)))
        throw new BadRequestException('Trạng thái hoặc nội dung phản hồi không hợp lệ.');
      body = { status, ...(typeof resolution === 'string' ? { resolution: resolution.trim() } : {}) };
    }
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
    const scoredReviews = reviews.filter((review) =>
      typeof review.npsScore === 'number' && review.npsScore >= 0 && review.npsScore <= 10);
    const promoters = scoredReviews.filter(
      (item) => Number(item.npsScore) >= 9,
    ).length;
    const detractors = scoredReviews.filter(
      (item) => Number(item.npsScore) <= 6,
    ).length;
    return {
      subscriptions: this.store.list('contracts', { status: 'ACTIVE' })
        .filter((contract) => orders.some((order) => order.id === contract.orderId &&
          !['COMPLETED', 'CANCELLED', 'REFUNDED'].includes(String(order.status)))).length,
      completionRate: orders.length ? completed.length / orders.length : 0,
      averageRating: reviews.length
        ? reviews.reduce((sum, item) => sum + Number(item.rating), 0) /
          reviews.length
        : null,
      nps: scoredReviews.length
        ? ((promoters - detractors) / scoredReviews.length) * 100
        : null,
      diaryUpdateCount: this.store.list('diaries').length,
      passedQualityChecks: this.store.list('qualityChecks', {
        result: 'PASSED',
      }).length,
    };
  }

  @Get('settings')
  @RequirePermissions('SETTINGS_MANAGE')
  settings() {
    return this.store.platformSettings();
  }

  @Patch('settings')
  @RequirePermissions('SETTINGS_MANAGE')
  updateSettings(
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    const { id, createdAt } = this.store.platformSettings();
    const settings = this.store.update('settings', id, { ...body, id, createdAt });
    this.store.audit(actor.id, 'UPDATE', 'SETTINGS', id, body);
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
            address: partner.address,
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
      const resource = this.store.update(collection, approval.resourceId, {
        status: collection === 'plots' && status === 'ACTIVE' ? 'AVAILABLE' : status,
      });
      if (collection === 'plots' && resource.kind === 'LOT') {
        for (const child of this.store.list('plots', { parentPlotId: resource.id, status: 'PENDING_APPROVAL' })) {
          if (child.managedByLotCount === true)
            this.store.update('plots', child.id, { status: resource.status });
        }
      }
      if (collection === 'partners' && status === 'ACTIVE' && resource.ownerId &&
          !this.store.findOne('farms', (farm) => farm.partnerId === resource.id)) {
        this.store.create('farms', {
          name: resource.name,
          region: resource.region,
          address: resource.address,
          certifications: resource.certifications ?? [],
          farmerId: resource.ownerId,
          partnerId: resource.id,
          status: 'ACTIVE',
        });
      }
    }
  }
}
