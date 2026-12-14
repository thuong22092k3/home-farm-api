import { matchesListSearch } from '../../platform/list-search.js';
import { orderLocation } from '../../platform/order-location.js';
import { withHarvestProgress } from '../logistics/order-harvest-progress.js';
import { Paginated } from '../../platform/pagination.js';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  ForbiddenException,
  NotFoundException,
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
import { type Entity, orderInventoryPlotIds } from '../../platform/domain.js';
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
  @Get('farms/:id/map')
  farmMap(@Param('id') id: string) {
    const farm = this.store.get('farms', id);
    const plots = this.store.list('plots').filter((plot) => plot.farmId === id);
    return {
      farm: { id, name: farm.name, region: farm.region, certifications: farm.certifications, imageUrl: farm.imageUrl, mapOutline: farm.mapOutline },
      plots: plots.filter((plot) => ['AVAILABLE', 'RESERVED', 'ADOPTED', 'GROWING', 'HARVESTED'].includes(String(plot.status)))
        .map((plot) => ({
          id: plot.id, name: plot.name ?? plot.cropType, cropType: plot.cropType,
          parentPlotId: plot.parentPlotId, kind: plot.kind ?? 'TREE',
          status: plot.status, price: plot.price, season: plot.season, imageUrl: plot.imageUrl,
          mapRow: plot.mapRow, mapColumn: plot.mapColumn,
          mapOutline: plot.kind === 'LOT' ? plot.mapOutline : undefined,
          mapPin: plot.kind !== 'LOT' && !plot.parentPlotId ? plot.mapPin : undefined,
          available: this.canReservePlot(plot, plots),
        })),
    };
  }

  private canReservePlot(plot: Entity, plots: Entity[]) {
    if (plot.status !== 'AVAILABLE') return false;
    if (plot.parentPlotId) {
      const parent = plots.find((entry) => entry.id === plot.parentPlotId);
      if (!parent || parent.kind !== 'LOT' || parent.status !== 'AVAILABLE') return false;
    }
    if (plot.kind !== 'LOT') return true;
    const children = plots.filter((child) => child.parentPlotId === plot.id &&
      child.status !== 'REJECTED' && !String(child.status).startsWith('SKETCH_'));
    return children.length > 0 && children.every((child) => child.status === 'AVAILABLE');
  }

  @Get('farms/:id')
  farm(@Param('id') id: string) {
    return {
      ...this.store.get('farms', id),
      plots: this.store.list('plots', { farmId: id }).filter((plot) => !String(plot.status).startsWith('SKETCH_')),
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
    const plots = this.store.list('plots', filters).filter((plot) => !String(plot.status).startsWith('SKETCH_'));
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
    const plot = this.store.get('plots', id);
    if (String(plot.status).startsWith('SKETCH_'))
      throw new NotFoundException('Không tìm thấy cây hoặc lô.');
    return plot;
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
    const farmPlots = this.store.list('plots').filter((entry) => entry.farmId === plot.farmId);
    const requested = body.treeIds;
    if (requested !== undefined && (plot.kind !== 'LOT' || !Array.isArray(requested) || requested.length < 2 ||
        requested.length > 100 || requested.some((id) => typeof id !== 'string') ||
        new Set(requested).size !== requested.length))
      throw new BadRequestException('Chọn từ 2 đến 100 cây khác nhau trong cùng nhà vườn.');
    const group = Array.isArray(requested) ? farmPlots.filter((tree) =>
      tree.kind !== 'LOT' && typeof tree.parentPlotId === 'string' && requested.includes(tree.id)) : [];
    if (Array.isArray(requested) && (group.length !== requested.length || !group.some((tree) => tree.parentPlotId === plot.id)))
      throw new BadRequestException('Các cây phải thuộc cùng nhà vườn và có ít nhất một cây trong lô đang chọn.');
    const inventory = group.length ? group : [plot];
    if (inventory.some((item) => !this.canReservePlot(item, farmPlots)))
      throw new BadRequestException('Cây hoặc lô đã được giữ chỗ hoặc nhận nuôi');
    const plan = this.store.get('plans', String(body.planId));
    const subtotal = inventory.reduce((sum, item) => sum + Number(item.price), 0);
    const total = Math.round(subtotal * Number(plan.priceMultiplier));
    if (!Number.isFinite(total) || total <= 0)
      throw new BadRequestException('Invalid order price');
    for (const item of inventory) this.store.update('plots', item.id, { status: 'RESERVED' });
    return this.store.create('orders', {
      customerId: actor.id,
      plotId: inventory[0].id,
      adoptionKind: group.length ? 'TREE_GROUP' : plot.kind === 'LOT' ? 'LOT' : 'TREE',
      ...(group.length ? {
        adoptionLotId: plot.id,
        adoptionLotIds: [...new Set(group.map((tree) => tree.parentPlotId))],
        adoptedTreeIds: group.map(({ id }) => id),
        adoptionBasePrice: subtotal,
      } : plot.kind === 'LOT' ? {
        adoptedTreeIds: farmPlots.filter((tree) => tree.parentPlotId === plot.id && tree.status === 'AVAILABLE').map((tree) => tree.id),
      } : {}),
      planId: plan.id,
      planName: plan.name,
      fulfillmentMethod: body.fulfillmentMethod,
      total,
      status: 'PENDING_PAYMENT',
      paymentMethod: null,
      paymentStatus: 'PENDING',
      paymentExpiresAt: Date.now() + 15 * 60 * 1000,
      harvestDate: plot.expectedHarvestAt,
    });
  }
  @Patch('orders/:id/plan')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('CUSTOMER')
  changePlan(@Param('id') id: string, @Body() body: Record<string, unknown>, @CurrentUser() actor: Entity) {
    const order = this.store.get('orders', id);
    if (order.customerId !== actor.id)
      throw new ForbiddenException('Access to this order is denied');
    if (order.status !== 'PENDING_PAYMENT')
      throw new BadRequestException('Chỉ đổi gói khi đơn chờ thanh toán');
    if (order.planId === body.planId) return order;
    const attempts = this.store.list('payments').filter((payment) => payment.orderId === id);
    if (attempts.some((payment) => payment.status === 'SUCCEEDED' ||
        (payment.mode === 'MOMO_SANDBOX' && payment.status === 'PENDING')))
      throw new BadRequestException('Đơn đang có giao dịch thanh toán, chưa thể đổi gói');
    const plot = this.store.get('plots', String(order.plotId));
    const plan = this.store.get('plans', String(body.planId));
    const total = Math.round(Number(order.adoptionBasePrice ?? plot.price) * Number(plan.priceMultiplier));
    if (!Number.isFinite(total) || total <= 0 || plan.status === 'INACTIVE' || plan.status === 'DRAFT')
      throw new BadRequestException('Gói nhận nuôi không hợp lệ');
    for (const payment of attempts) {
      if (payment.status === 'PENDING')
        this.store.update('payments', payment.id, { status: 'CANCELLED' });
    }
    return this.store.update('orders', id, { planId: plan.id, planName: plan.name, total });
  }

  @Get('orders')
  @UseGuards(PortalAuthGuard)
  @Paginated('commerce.orders')
  orders(@Query() query: Record<string, string>, @CurrentUser() actor: Entity) {
    const { q, orderView, ...filters } = query;
    const planNames = new Map(this.store.list('plans').map((plan) => [plan.id, plan.name]));
    return this.store
      .list('orders', filters)
      .filter((order) => this.canReadOrder(order, actor))
      .filter((order) => matchesListSearch(q, order.id, order.orderCode, order.code))
      .map((order) => withHarvestProgress(this.store, {
        ...order,
        planName: order.planName ?? planNames.get(String(order.planId)),
      }))
      .filter((order) => {
        if (orderView === 'completed') return order.status === 'COMPLETED';
        if (orderView === 'handover') {
          return Boolean(order.handedOverAt) && ['HARVESTED', 'FULFILLING'].includes(String(order.status));
        }
        return true;
      });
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
    const planName = order.planName ??
      this.store.findOne('plans', (plan) => plan.id === order.planId)?.name;
    return withHarvestProgress(this.store, {
      ...order,
      planName,
      ...orderLocation(order, this.store.list('plots'), this.store.list('farms')),
    });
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

  @Get('orders/:id/claim')
  @UseGuards(PortalAuthGuard)
  claims(@Param('id') id: string, @CurrentUser() actor: Entity) {
    const order = this.store.get('orders', id);
    if (order.customerId !== actor.id)
      throw new ForbiddenException('Đơn hàng không thuộc tài khoản của bạn.');
    return this.store.list('supportTickets')
      .filter((ticket) => ticket.orderId === id && ticket.requesterId === actor.id && ticket.category === 'HARVEST_CLAIM')
      .map(({ id, description, status, createdAt, updatedAt, resolution, claimPhoto }) =>
        ({ id, description, status, createdAt, updatedAt, resolution, hasPhoto: Boolean(claimPhoto) }));
  }

  @Post('orders/:id/claim')
  @UseGuards(PortalAuthGuard)
  claim(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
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
    const description = this.requestContent(body.content);
    const photo = this.claimPhoto(body.photo);
    const existing = this.store.findOne(
      'supportTickets',
      (ticket) =>
        ticket.orderId === id &&
        ticket.requesterId === actor.id &&
        ticket.category === 'HARVEST_CLAIM' &&
        ticket.description === description &&
        ticket.claimPhoto === photo &&
        ['OPEN', 'IN_PROGRESS'].includes(String(ticket.status)),
    );
    if (existing) return { id: existing.id, status: existing.status };
    const ticket = this.store.create('supportTickets', {
      subject: 'Báo vấn đề giao nhận · #' + id.slice(0, 8).toUpperCase(),
      orderId: id,
      requesterId: actor.id,
      description,
      ...(photo ? { claimPhoto: photo } : {}),
      status: 'OPEN',
      priority: 'NORMAL',
      category: 'HARVEST_CLAIM',
      createdBy: actor.id,
    });
    return { id: ticket.id, status: ticket.status };
  }

  private claimPhoto(value: unknown) {
    if (value === undefined) return;
    const prefix = 'data:image/jpeg;base64,';
    const maxBytes = 55 * 1024;
    if (typeof value !== 'string' || !value.startsWith(prefix) ||
        value.length > prefix.length + 4 * Math.ceil(maxBytes / 3))
      throw new BadRequestException('Ảnh khiếu nại phải là JPEG, tối đa 55 KB sau khi nén.');
    const encoded = value.slice(prefix.length);
    const image = Buffer.from(encoded, 'base64');
    if (image.length < 5 || image.length > maxBytes || image.toString('base64') !== encoded ||
        image[0] !== 0xff || image[1] !== 0xd8 || image[2] !== 0xff ||
        image[image.length - 2] !== 0xff || image[image.length - 1] !== 0xd9)
      throw new BadRequestException('Ảnh khiếu nại không hợp lệ.');
    return value;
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
    for (const plotId of orderInventoryPlotIds(order))
      this.store.update('plots', plotId, { status: 'ADOPTED', customerId: order.customerId });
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
      ['HARVESTED', 'COMPLETED', 'EXPIRED', 'CANCELLED', 'REFUNDED'].includes(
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
    for (const plotId of orderInventoryPlotIds(order))
      this.store.update('plots', plotId, { status: 'AVAILABLE', customerId: null });
    return this.store.update('orders', id, {
      status: 'CANCELLED',
      cancelReason: body?.reason,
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
    const allowedOrders = new Map(this.store.list('orders')
      .filter((order) => this.canReadOrder(order, actor)).map((order) => [order.id, order]));
    return this.store.list('contracts', query).flatMap((contract) => {
      const order = allowedOrders.get(String(contract.orderId));
      return order ? [{ ...contract, customerId: order.customerId, orderStatus: order.status }] : [];
    });
  }
}
