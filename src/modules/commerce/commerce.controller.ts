import { withHarvestProgress } from '../logistics/order-harvest-progress.js';
import { Paginated } from '../../platform/pagination.js';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  ForbiddenException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { PlatformStore } from '../../platform/platform-store.service.js';
import { PortalAuthGuard } from '../../platform/auth/portal-auth.guard.js';
import { RolesGuard } from '../../platform/auth/roles.guard.js';
import { Roles } from '../../platform/auth/roles.decorator.js';
import { CurrentUser } from '../../platform/auth/current-user.decorator.js';
import type { Entity } from '../../platform/domain.js';
import { provinces, wardsByProvince } from './administrative-units.js';

// Former province names under Resolution 202/2025/QH15.
const formerProvinces: Record<string, string[]> = {
  'tuyen quang': ['ha giang'],
  'lao cai': ['yen bai'],
  'thai nguyen': ['bac kan'],
  'phu tho': ['vinh phuc', 'hoa binh'],
  'bac ninh': ['bac giang'],
  'hung yen': ['thai binh'],
  'hai phong': ['hai duong'],
  'ninh binh': ['ha nam', 'nam dinh'],
  'quang tri': ['quang binh'],
  'da nang': ['quang nam'],
  'quang ngai': ['kon tum'],
  'gia lai': ['binh dinh'],
  'khanh hoa': ['ninh thuan'],
  'lam dong': ['binh thuan', 'dak nong'],
  'dak lak': ['phu yen'],
  'ho chi minh': ['binh duong', 'ba ria vung tau'],
  'dong nai': ['binh phuoc'],
  'tay ninh': ['long an'],
  'can tho': ['hau giang', 'soc trang'],
  'vinh long': ['ben tre', 'tra vinh'],
  'dong thap': ['tien giang'],
  'ca mau': ['bac lieu'],
  'an giang': ['kien giang'],
};

@Controller()
export class CommerceController {
  constructor(private readonly store: PlatformStore) {}

  @Get('administrative-units/provinces')
  provinces() {
    return provinces;
  }

  @Get('administrative-units/provinces/:code/wards')
  wards(@Param('code') code: string) {
    return /^\d{2}$/.test(code) ? (wardsByProvince[code] ?? []) : [];
  }

  @Get('farms')
  @Paginated('commerce.farms')
  farms(@Query() query: Record<string, string>) {
    return this.store.list('farms', query);
  }
  @Get('farms/:id')
  farm(@Param('id') id: string) {
    return {
      ...this.store.get('farms', id),
      plots: this.store.list('plots', { farmId: id }),
    };
  }
  @Get('plots')
  @Paginated('commerce.plots')
  plots(@Query() query: Record<string, string>) {
    const {
      q,
      farmId,
      farmName,
      address,
      province,
      district,
      ward,
      hamlet,
      cropCategory,
      growingRegion,
      priceBelow,
      ...filters
    } = query;
    const plots = this.store.list('plots', filters);
    const normalize = (value: unknown) =>
      String(value ?? '')
        .normalize('NFD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/đ/g, 'd');
    const tokenize = (value: unknown) =>
      typeof value === 'string'
        ? normalize(value).trim().split(/\s+/).filter(Boolean)
        : [];
    const terms = tokenize(q);
    const farmTerms = tokenize(farmName);
    const addressTerms = tokenize(address);
    const addressLevels = {
      province: normalize(province).replace(/^(?:tinh|thanh pho) /, ''),
      district,
      ward: normalize(ward).replace(/^(?:xa|phuong|dac khu) /, ''),
      hamlet,
    };
    const levelTerms = Object.entries(addressLevels)
      .map(([key, value]) => ({
        key,
        terms: tokenize(value),
      }))
      .filter(({ terms }) => terms.length);
    const matchingPlots = farmId
      ? plots.filter((plot) => plot.farmId === farmId)
      : plots;
    if (
      !terms.length &&
      !farmTerms.length &&
      !addressTerms.length &&
      !levelTerms.length &&
      !cropCategory &&
      !growingRegion &&
      !priceBelow
    )
      return matchingPlots;
    const maxPrice = Number(priceBelow);
    const westernRegions = [
      'mien tay',
      'long an',
      'tien giang',
      'ben tre',
      'tra vinh',
      'vinh long',
      'dong thap',
      'an giang',
      'kien giang',
      'can tho',
      'hau giang',
      'soc trang',
      'bac lieu',
      'ca mau',
    ];
    const vegetables = [
      'ca chua',
      'rau',
      'cai',
      'ca rot',
      'khoai',
      'dua leo',
      'dua chuot',
      'bi',
      'muop',
      'hanh',
      'toi',
    ];
    const fruits = [
      'xoai',
      'buoi',
      'dua xiem',
      'dua hau',
      'dua lua',
      'chom chom',
      'vai',
      'nhan',
      'man',
      'bo',
      'mang cut',
      'dau tay',
      'cam',
      'quyt',
      'oi',
      'chuoi',
      'mit',
      'sau rieng',
      'thanh long',
    ];
    const containsTerm = (value: string, term: string) =>
      ` ${value.replace(/[^a-z0-9]+/g, ' ')} `.includes(` ${term} `);
    const farms = new Map(
      this.store.list('farms').map((farm) => [farm.id, farm]),
    );
    return matchingPlots.filter((plot) => {
      const farm = farms.get(String(plot.farmId));
      const name = normalize(farm?.name);
      const location = normalize(
        [
          farm?.region,
          farm?.address,
          ...Object.keys(addressLevels).map((key) => farm?.[key]),
        ].join(' '),
      );
      if (!farmTerms.every((term) => name.includes(term))) return false;
      if (!addressTerms.every((term) => location.includes(term))) return false;
      const matchesLevels = levelTerms.every(({ key, terms: requested }) => {
        const recorded =
          farm?.[key] || (key === 'province' ? farm?.region : undefined);
        const value = normalize(recorded || farm?.address);
        if (key === 'province') {
          const name = requested.join(' ');
          return [name, ...(formerProvinces[name] ?? [])].some((alias) =>
            containsTerm(value, alias),
          );
        }
        return requested.every((term) => value.includes(term));
      });
      if (!matchesLevels) return false;
      const searchable = normalize(
        [plot.cropType, plot.name, name, location].join(' '),
      );
      if (!terms.every((term) => searchable.includes(term))) return false;
      const region = normalize(farm?.region);
      if (
        growingRegion === 'MEKONG' &&
        !westernRegions.some((place) => containsTerm(region, place))
      )
        return false;
      if (
        priceBelow &&
        (!Number.isFinite(maxPrice) ||
          maxPrice <= 0 ||
          !(Number(plot.price) < maxPrice))
      )
        return false;
      if (!cropCategory) return true;

      const declaredCategory = normalize(plot.category);
      if (
        ['fruit', 'vegetable', 'trai cay', 'rau cu'].includes(declaredCategory)
      )
        return (
          cropCategory ===
          (['fruit', 'trai cay'].includes(declaredCategory)
            ? 'FRUIT'
            : 'VEGETABLE')
        );
      const crop = normalize(plot.cropType ?? plot.name);
      if (vegetables.some((name) => containsTerm(crop, name)))
        return cropCategory === 'VEGETABLE';
      return (
        cropCategory === 'FRUIT' &&
        fruits.some((name) => containsTerm(crop, name))
      );
    });
  }
  @Get('plots/:id')
  plot(@Param('id') id: string) {
    return this.store.get('plots', id);
  }
  @Get('plans')
  @Paginated('commerce.plans')
  plans() {
    return this.store.list('plans');
  }

  @Post('orders')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('CUSTOMER')
  createOrder(@Body() body: Record<string, unknown>, @CurrentUser() actor: Entity) {
    this.store.requireFields(body, [
      'plotId',
      'planId',
      'fulfillmentMethod',
    ]);
    if (!['HOME_DELIVERY', 'FARM_PICKUP'].includes(String(body.fulfillmentMethod)))
      throw new BadRequestException('Invalid fulfillment method');
    const plot = this.store.get('plots', String(body.plotId));
    if (plot.status !== 'AVAILABLE')
      throw new BadRequestException('Plot is not available');
    const plan = this.store.get('plans', String(body.planId));
    const total = Number(plot.price) * Number(plan.priceMultiplier);
    if (!Number.isFinite(total) || total <= 0)
      throw new BadRequestException('Invalid order price');
    this.store.update('plots', plot.id, { status: 'RESERVED' });
    return this.store.create('orders', {
      customerId: actor.id,
      plotId: plot.id,
      planId: plan.id,
      fulfillmentMethod: body.fulfillmentMethod,
      total,
      status: 'PENDING_PAYMENT',
      paymentMethod: null,
      paymentStatus: 'PENDING',
      paymentExpiresAt: Date.now() + 15 * 60 * 1000,
      harvestDate: plot.expectedHarvestAt,
    });
  }
  @Get('orders')
  @UseGuards(PortalAuthGuard)
  @Paginated('commerce.orders')
  orders(@Query() query: Record<string, string>, @CurrentUser() actor: Entity) {
    return this.store
      .list('orders', query)
      .filter((order) => this.canReadOrder(order, actor))
      .map((order) => withHarvestProgress(this.store, order));
  }
  @Get('orders/new-count')
  @UseGuards(PortalAuthGuard)
  newOrderCount(@CurrentUser() user: Entity) {
    const items = this.store
      .list('orders')
      .filter(
        (order) =>
          order.customerId === user.id &&
          ['PENDING_PAYMENT', 'PAID', 'AWAITING_FARMER_CONFIRMATION'].includes(
            String(order.status),
          ),
      );
    return { count: items.length };
  }

  @Get('orders/:id')
  @UseGuards(PortalAuthGuard)
  order(@Param('id') id: string, @CurrentUser() actor: Entity) {
    const order = this.store.get('orders', id);
    if (!this.canReadOrder(order, actor))
      throw new ForbiddenException('Access to this order is denied');
    return withHarvestProgress(this.store, order);
  }
  @Get('orders/:id/conversation')
  @UseGuards(PortalAuthGuard)
  conversation(@Param('id') id: string, @CurrentUser() actor: Entity) {
    const { order, farmerId } = this.orderParticipants(id, actor);
    const participants = [order.customerId, farmerId];
    return this.store
      .list('messages')
      .filter(
        (message) =>
          message.scope === 'ORDER' &&
          message.orderId === id &&
          participants.includes(message.senderId) &&
          participants.includes(message.recipientId),
      );
  }

  @Post('orders/:id/conversation')
  @UseGuards(PortalAuthGuard)
  askFarmer(
    @Param('id') id: string,
    @Body('content') content: unknown,
    @CurrentUser() actor: Entity,
  ) {
    const { order, farmerId } = this.orderParticipants(id, actor);
    const recipientId =
      actor.id === farmerId ? String(order.customerId) : farmerId;
    const message = this.store.create('messages', {
      scope: 'ORDER',
      orderId: id,
      senderId: actor.id,
      recipientId,
      content: this.requestContent(content),
      readAt: null,
    });
    this.store.notify(
      recipientId,
      'NEW_MESSAGE',
      'Bạn có tin nhắn mới về đơn hàng',
      {
        orderId: id,
        messageId: message.id,
      },
    );
    return message;
  }

  @Post('orders/:id/claim')
  @UseGuards(PortalAuthGuard)
  claim(
    @Param('id') id: string,
    @Body('content') content: unknown,
    @CurrentUser() actor: Entity,
  ) {
    const order = this.store.get('orders', id);
    if (order.customerId !== actor.id)
      throw new ForbiddenException('Đơn hàng không thuộc tài khoản của bạn.');
    if (
      !['HARVESTED', 'FULFILLING', 'COMPLETED'].includes(String(order.status))
    )
      throw new BadRequestException(
        'Đơn hàng chưa đến giai đoạn thu hoạch hoặc giao nhận.',
      );
    const description = this.requestContent(content);
    const existing = this.store.findOne(
      'supportTickets',
      (ticket) =>
        ticket.orderId === id &&
        ticket.requesterId === actor.id &&
        ticket.category === 'HARVEST_CLAIM' &&
        ticket.description === description &&
        ticket.status === 'OPEN',
    );
    if (existing) return existing;
    return this.store.create('supportTickets', {
      subject: 'Báo vấn đề giao nhận · #' + id.slice(0, 8).toUpperCase(),
      orderId: id,
      requesterId: actor.id,
      description,
      status: 'OPEN',
      priority: 'NORMAL',
      category: 'HARVEST_CLAIM',
      createdBy: actor.id,
    });
  }

  private farmerOwnsOrder(order: Entity, farmerId: string) {
    const plot = this.store.findOne('plots', (item) => item.id === order.plotId);
    return !!plot && !!this.store.findOne(
      'farms', (farm) => farm.id === plot.farmId && farm.farmerId === farmerId,
    );
  }

  private canReadOrder(order: Entity, actor: Entity) {
    if (actor.role === 'CUSTOMER') return order.customerId === actor.id;
    if (actor.role === 'FARMER') return this.farmerOwnsOrder(order, actor.id);
    return (actor.role === 'ADMIN' || actor.role === 'SUPER_ADMIN') &&
      Array.isArray(actor.permissions) && actor.permissions.includes('ORDERS_READ');
  }

  private orderParticipants(id: string, actor: Entity) {
    const order = this.store.get('orders', id);
    const plot = this.store.get('plots', String(order.plotId));
    const farmerId = String(
      this.store.get('farms', String(plot.farmId)).farmerId,
    );
    if (actor.id !== order.customerId && actor.id !== farmerId)
      throw new ForbiddenException('Bạn không có quyền xem hội thoại này.');
    return { order, farmerId };
  }

  private requestContent(content: unknown) {
    if (
      typeof content !== 'string' ||
      !content.trim() ||
      content.trim().length > 2000
    )
      throw new BadRequestException('Nội dung phải có từ 1 đến 2.000 ký tự.');
    return content.trim();
  }

  @Patch('orders/:id/confirm')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('FARMER')
  confirm(@Param('id') id: string, @CurrentUser() actor: Entity) {
    const order = this.store.get('orders', id);
    if (!this.farmerOwnsOrder(order, actor.id))
      throw new ForbiddenException('Access to this order is denied');
    if (
      order.status !== 'PAID' &&
      !(
        order.status === 'AWAITING_FARMER_CONFIRMATION' &&
        order.paymentMethod === 'COD'
      )
    )
      throw new BadRequestException('Order is not ready for confirmation');
    this.store.update('plots', String(order.plotId), {
      status: 'ADOPTED',
      customerId: order.customerId,
    });
    this.store.notify(
      String(order.customerId),
      'ORDER_CONFIRMED',
      'Nông dân đã xác nhận đơn hàng',
      { orderId: id },
    );
    return this.store.update('orders', id, {
      status: 'CONFIRMED',
      confirmedBy: actor.id,
    });
  }
  @Patch('orders/:id/cancel')
  @UseGuards(PortalAuthGuard)
  cancel(@Param('id') id: string, @Body() body: Record<string, unknown>, @CurrentUser() actor: Entity) {
    const order = this.store.get('orders', id);
    const adminCanWrite = (actor.role === 'ADMIN' || actor.role === 'SUPER_ADMIN') &&
      Array.isArray(actor.permissions) && actor.permissions.includes('ORDERS_WRITE');
    if (!adminCanWrite && !(actor.role === 'CUSTOMER' && order.customerId === actor.id) &&
      !(actor.role === 'FARMER' && this.farmerOwnsOrder(order, actor.id)))
      throw new ForbiddenException('Access to this order is denied');
    if (
      ['HARVESTED', 'COMPLETED', 'EXPIRED', 'CANCELLED'].includes(
        String(order.status),
      )
    )
      throw new BadRequestException('Order can no longer be cancelled');
    if (
      order.status === 'PENDING_PAYMENT' &&
      this.store.findOne(
        'payments',
        (payment) => payment.orderId === id && payment.status === 'SUCCEEDED',
      )
    )
      throw new BadRequestException('Payment confirmation is being processed');
    this.store.update('plots', String(order.plotId), {
      status: 'AVAILABLE',
      customerId: null,
    });
    return this.store.update('orders', id, {
      status: 'CANCELLED',
      cancelReason: body.reason,
    });
  }

  @Post('contracts/:orderId/activate')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('FARMER')
  activate(
    @Param('orderId') orderId: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() actor: Entity,
  ) {
    const order = this.store.get('orders', orderId);
    if (!this.farmerOwnsOrder(order, actor.id))
      throw new ForbiddenException('Access to this order is denied');
    if (order.status !== 'CONFIRMED')
      throw new BadRequestException('Order must be confirmed first');
    const existing = this.store.findOne(
      'contracts',
      (item) => item.orderId === orderId,
    );
    if (existing) return existing;
    const contract = this.store.create('contracts', {
      orderId,
      customerId: order.customerId,
      plotId: order.plotId,
      status: 'ACTIVE',
      seasonStartedAt: body.seasonStartedAt ?? new Date().toISOString(),
      certificateName: body.certificateName,
    });
    this.store.update('orders', orderId, { status: 'GROWING' });
    this.store.notify(
      String(order.customerId),
      'SEASON_STARTED',
      'Vụ mùa đã được khởi tạo',
      { contractId: contract.id },
    );
    return contract;
  }
  @Get('contracts')
  @UseGuards(PortalAuthGuard)
  @Paginated('commerce.contracts')
  contracts(@Query() query: Record<string, string>, @CurrentUser() actor: Entity) {
    const allowedOrders = new Set(this.store.list('orders')
      .filter((order) => this.canReadOrder(order, actor)).map((order) => order.id));
    return this.store.list('contracts', query).filter((contract) =>
      typeof contract.orderId === 'string' && allowedOrders.has(contract.orderId));
  }
}
