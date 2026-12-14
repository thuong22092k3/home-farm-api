import { matchesListSearch } from '../../platform/list-search.js';
import { farmerWalletBalance } from '../../platform/events/domain-events.js';
import { withHarvestProgress } from '../logistics/order-harvest-progress.js';
import { FarmerScope } from './farmer-scope.js';
import { Paginated } from '../../platform/pagination.js';
import { orderLocation } from '../../platform/order-location.js';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../../platform/auth/current-user.decorator.js';
import { PortalAuthGuard } from '../../platform/auth/portal-auth.guard.js';
import { Roles } from '../../platform/auth/roles.decorator.js';
import { RolesGuard } from '../../platform/auth/roles.guard.js';
import { type Entity, orderInventoryPlotIds, orderJournalPlotId } from '../../platform/domain.js';
import { PlatformStore } from '../../platform/platform-store.service.js';

function containsPoint(outline: unknown, point: [number, number]) {
  if (!Array.isArray(outline) || outline.length < 3) return false;
  const [x, y] = point;
  let inside = false;
  for (let i = 0, previous = outline.length - 1; i < outline.length; previous = i++) {
    const [ax, ay] = outline[previous];
    const [bx, by] = outline[i];
    if ((x - ax) * (by - ay) === (y - ay) * (bx - ax) &&
        x >= Math.min(ax, bx) && x <= Math.max(ax, bx) &&
        y >= Math.min(ay, by) && y <= Math.max(ay, by)) return true;
    if ((ay > y) !== (by > y) && x < ax + (y - ay) * (bx - ax) / (by - ay))
      inside = !inside;
  }
  return inside;
}

@Controller('farmer')
@UseGuards(PortalAuthGuard, RolesGuard)
@Roles('FARMER')
export class FarmerPortalController extends FarmerScope {
  constructor(store: PlatformStore) {
    super(store);
  }

  @Get('dashboard')
  dashboard(@CurrentUser() farmer: Entity) {
    const farms = this.farmerFarms(farmer.id);
    const plots = this.farmerPlots(farmer.id);
    const plotIds = new Set(plots.map((item) => item.id));
    const orders = this.store
      .list('orders')
      .filter((item) => plotIds.has(String(item.plotId)));
    const readings = this.store
      .list('iotReadings')
      .filter((item) => plotIds.has(String(item.plotId)));
    const latestReading = readings.sort((a, b) =>
      String(b.measuredAt).localeCompare(String(a.measuredAt)),
    )[0];
    return {
      metrics: {
        farms: farms.length,
        totalPlots: plots.length,
        adoptedPlots: plots.filter(
          (item) => item.status === 'ADOPTED' || item.status === 'GROWING',
        ).length,
        availablePlots: plots.filter((item) => item.status === 'AVAILABLE')
          .length,
        pendingOrders: orders.filter((item) => item.status === 'PAID').length,
        activeOrders: orders.filter((item) =>
          ['CONFIRMED', 'GROWING', 'HARVESTED', 'FULFILLING'].includes(
            String(item.status),
          ),
        ).length,
        expectedRevenue: orders
          .filter(
            (item) => !['CANCELLED', 'REFUNDED'].includes(String(item.status)),
          )
          .reduce((sum, item) => sum + Number(item.total), 0),
      },
      latestReading,
      upcomingHarvests: plots
        .filter((item) => item.expectedHarvestAt)
        .sort((a, b) =>
          String(a.expectedHarvestAt).localeCompare(
            String(b.expectedHarvestAt),
          ),
        )
        .slice(0, 5),
      tasks: this.buildTasks(farmer.id, orders, plots),
    };
  }

  @Get('orders')
  @Paginated('farmer-portal.orders')
  orders(
    @CurrentUser() farmer: Entity,
    @Query() query: Record<string, string>,
  ): Entity[] {
    const { plotId, q, status, ...filters } = query;
    const plotRecords = this.farmerPlots(farmer.id);
    const plots = new Map(plotRecords.map((plot) => [plot.id, plot]));
    const farms = this.farmerFarms(farmer.id);
    return this.store.list('orders', filters).flatMap((order) => {
      const plot = plots.get(orderJournalPlotId(order));
      if (!plot || (plotId && plotId !== plot.id && !orderInventoryPlotIds(order).includes(plotId)) ||
          (status && order.status !== status)) return [];
      const plotName = plot.name ?? plot.cropType;
      const customerName = this.store.findOne('users', (item) => item.id === order.customerId)?.name;
      const location = orderLocation(order, plotRecords, farms, false);
      if (!matchesListSearch(q, order.id, order.orderCode, order.code, plotName, customerName,
        location.farmName, location.lotNames.join(' '))) return [];
      return [{
        ...order,
        plotName,
        customerName,
        ...location,
        ...(order.adoptionKind === 'TREE_GROUP' ? {
          adoptedTrees: orderInventoryPlotIds(order).map((id) => ({
            id,
            name: plots.get(id)?.name ?? plots.get(id)?.cropType ?? id,
            lotId: plots.get(id)?.parentPlotId,
            lotName: plots.get(String(plots.get(id)?.parentPlotId))?.name ?? plots.get(String(plots.get(id)?.parentPlotId))?.cropType,
          })),
        } : {}),
      }];
    });
  }

  @Get('orders/new')
  @Paginated('farmer-portal.new-orders')
  newOrders(@CurrentUser() farmer: Entity, @Query() query: Record<string, string>) {
    return this.orders(farmer, query).filter(
      (order) => this.isReadyForConfirmation(order),
    );
  }

  @Get('orders/:id')
  order(@Param('id') id: string, @CurrentUser() farmer: Entity) {
    const order = this.store.get('orders', id);
    this.assertOwnsPlot(farmer.id, String(order.plotId));
    const plotRecords = this.farmerPlots(farmer.id);
    const farms = this.farmerFarms(farmer.id);
    return {
      ...withHarvestProgress(this.store, order),
      customerName: this.store.findOne('users', (item) => item.id === order.customerId)?.name,
      plot: plotRecords.find((plot) => plot.id === orderJournalPlotId(order)),
      ...orderLocation(order, plotRecords, farms),
      payment: this.store.findOne('payments', (item) => item.orderId === id),
      contract: this.store.findOne('contracts', (item) => item.orderId === id),
    };
  }

  @Patch('orders/:id/confirm')
  confirmOrder(@Param('id') id: string, @CurrentUser() farmer: Entity) {
    const order = this.store.get('orders', id);
    this.assertOwnsPlot(farmer.id, String(order.plotId));
    if (!this.isReadyForConfirmation(order))
      throw new ForbiddenException('Order is not ready for confirmation');
    for (const plotId of orderInventoryPlotIds(order))
      this.store.update('plots', plotId, { status: 'ADOPTED', customerId: order.customerId });
    const updated = this.store.update('orders', id, {
      status: 'CONFIRMED',
      confirmedBy: farmer.id,
    });
    this.store.notify(
      String(order.customerId),
      'ORDER_CONFIRMED',
      'Nhà vườn đã xác nhận đơn hàng',
      { orderId: id },
    );
    return updated;
  }

  private isReadyForConfirmation(order: Entity) {
    return (
      order.status === 'PAID' ||
      (order.status === 'AWAITING_FARMER_CONFIRMATION' &&
        order.paymentMethod === 'COD')
    );
  }

  @Get('plots')
  @Paginated('farmer-portal.plots')
  plots(@CurrentUser() farmer: Entity, @Query() query: Record<string, string>) {
    const farmIds = new Set(this.farmerFarms(farmer.id).map((item) => item.id));
    const { includeSketch, q, status, ...filters } = query;
    return this.store
      .list('plots', filters)
      .filter((item) => farmIds.has(String(item.farmId)) && item.status !== 'SKETCH_REMOVED' &&
        (includeSketch === 'true' || item.status !== 'SKETCH_DRAFT') &&
        (!status || item.status === status) && matchesListSearch(q, item.id, item.name, item.cropType, item.season));
  }

  @Get('farms')
  farms(@CurrentUser() farmer: Entity) {
    return this.farmerFarms(farmer.id);
  }

  @Post('farms')
  createFarm(@Body() body: Record<string, unknown>, @CurrentUser() farmer: Entity) {
    const { name, region } = body;
    if (typeof name !== 'string' || !name.trim() || name.length > 180 ||
        typeof region !== 'string' || !region.trim() || region.length > 180)
      throw new BadRequestException('Nhập tên và khu vực nhà vườn.');
    const { imageUrl } = body;
    if (imageUrl !== undefined && (
      typeof imageUrl !== 'string' || imageUrl.length > 2048 ||
      !URL.canParse(imageUrl) || !['http:', 'https:'].includes(new URL(imageUrl).protocol)
    )) throw new BadRequestException('Đường dẫn ảnh nhà vườn không hợp lệ.');
    return this.store.create('farms', {
      name: name.trim(), region: region.trim(), farmerId: farmer.id,
      ...(imageUrl ? { imageUrl } : {}),
      mapOutline: this.mapOutline(body.mapOutline), status: 'ACTIVE',
    });
  }

  @Patch('farms/:id/sketch')
  saveFarmSketch(@Param('id') id: string, @Body() body: Record<string, unknown>, @CurrentUser() farmer: Entity) {
    this.assertOwnsFarm(farmer.id, id);
    return this.store.update('farms', id, { mapOutline: this.mapOutline(body.mapOutline) });
  }

  @Post('farms/:id/sketch/items')
  createSketchItem(@Param('id') id: string, @Body() body: Record<string, unknown>, @CurrentUser() farmer: Entity) {
    this.assertOwnsFarm(farmer.id, id);
    const { kind, requestId } = body;
    if ((kind !== 'LOT' && kind !== 'TREE') || typeof requestId !== 'string' || !/^[a-z0-9-]{16,64}$/i.test(requestId))
      throw new BadRequestException('Loại đối tượng phác thảo không hợp lệ.');
    const items = this.store.list('plots', { farmId: id });
    const existing = items.find((item) => item.sketchRequestId === requestId);
    if (existing) return existing;
    const geometry = this.sketchGeometry(kind, body);
    if (!geometry.mapOutline && !geometry.mapPin)
      throw new BadRequestException('Vẽ lô hoặc đặt điểm cây trước khi lưu.');
    const number = items.filter((item) => item.kind === kind).length + 1;
    const fields = {
      ...geometry, kind, farmId: id, parentPlotId: null, status: 'SKETCH_DRAFT',
      name: `${kind === 'LOT' ? 'Lô' : 'Cây lẻ'} ${number}`, sketchRequestId: requestId,
    };
    this.validateMapPosition(fields);
    return this.store.create('plots', fields);
  }

  @Patch('plots/:id/sketch')
  updateSketchItem(@Param('id') id: string, @Body() body: Record<string, unknown>, @CurrentUser() farmer: Entity) {
    this.assertOwnsPlot(farmer.id, id);
    const plot = this.store.get('plots', id);
    if (plot.status === 'SKETCH_REMOVED' || plot.parentPlotId)
      throw new BadRequestException('Đối tượng này không nằm trực tiếp trên sơ đồ vườn.');
    const fields = this.sketchGeometry(plot.kind, body);
    this.validateMapPosition({ ...plot, ...fields });
    return this.store.update('plots', id, fields);
  }

  @Patch('plots/:id/sketch/remove')
  removeSketchItem(@Param('id') id: string, @CurrentUser() farmer: Entity) {
    this.assertOwnsPlot(farmer.id, id);
    const plot = this.store.get('plots', id);
    if (plot.status === 'SKETCH_DRAFT' && plot.kind === 'LOT') {
      const children = this.store.list('plots', { parentPlotId: id }).filter((item) => item.status !== 'SKETCH_REMOVED');
      if (children.some((item) => item.status !== 'SKETCH_DRAFT'))
        throw new BadRequestException('Lô đã có cây gửi duyệt. Hãy xử lý hồ sơ cây trước.');
      for (const child of children) this.store.update('plots', child.id, { status: 'SKETCH_REMOVED' });
    }
    return this.store.update('plots', id, {
      mapOutline: null, mapPin: null,
      ...(plot.status === 'SKETCH_DRAFT' ? { status: 'SKETCH_REMOVED' } : {}),
    });
  }

  private sketchGeometry(kind: unknown, body: Record<string, unknown>) {
    return kind === 'LOT'
      ? { mapOutline: this.mapOutline(body.mapOutline), mapPin: null }
      : { mapOutline: null, mapPin: this.mapPin(body.mapPin) };
  }

  private mapOutline(value: unknown) {
    if (value === null) return null;
    if (!Array.isArray(value) || value.length < 3 || value.length > 32 ||
        !value.every((point) => Array.isArray(point) && point.length === 2 &&
          point.every((coordinate: unknown) => typeof coordinate === 'number' &&
            Number.isInteger(coordinate) && coordinate >= 0 && coordinate <= 100)))
      throw new BadRequestException('Vẽ ranh giới bằng 3–32 điểm trên mặt sơ đồ.');
    const area = value.reduce((total, [x, y], i) => {
      const [nextX, nextY] = value[(i + 1) % value.length];
      return total + x * nextY - nextX * y;
    }, 0);
    if (Math.abs(area) < 8)
      throw new BadRequestException('Ranh giới cần bao quanh một vùng có diện tích.');
    return value;
  }

  private mapPin(value: unknown) {
    if (value === null) return null;
    if (!Array.isArray(value) || value.length !== 2 ||
        !value.every((coordinate) => Number.isInteger(coordinate) && coordinate >= 0 && coordinate <= 100))
      throw new BadRequestException('Điểm cây phải nằm trên khung sơ đồ.');
    return value;
  }

  @Get('plots/:id')
  plot(@Param('id') id: string, @CurrentUser() farmer: Entity) {
    this.assertOwnsPlot(farmer.id, id);
    const plot = this.store.get('plots', id);
    const latest = (collection: 'diaries' | 'iotReadings', field: string) =>
      this.store.list(collection, { plotId: id })
        .sort((a, b) => String(b[field] ?? b.createdAt).localeCompare(String(a[field] ?? a.createdAt)))[0];
    return {
      ...plot,
      ...(plot.kind === 'LOT' ? { treeCount: this.lotTrees(plot.id).length } : {}),
      farm: this.store.get('farms', String(plot.farmId)),
      parentLot: plot.parentPlotId
        ? this.store.findOne('plots', (item) => item.id === plot.parentPlotId && item.farmId === plot.farmId)
        : undefined,
      latestDiary: latest('diaries', 'occurredAt'),
      latestReading: latest('iotReadings', 'measuredAt'),
    };
  }

  private plotFields(body: Record<string, unknown>) {
    const fields: Record<string, unknown> = {};
    if ('mapOutline' in body) fields.mapOutline = this.mapOutline(body.mapOutline);
    if ('mapPin' in body) fields.mapPin = this.mapPin(body.mapPin);
    for (const key of ['farmId', 'name', 'cropType', 'season', 'expectedHarvestAt', 'kind']) {
      if (!(key in body)) continue;
      const value = body[key];
      if (typeof value !== 'string' || !value.trim() || value.length > 180)
        throw new BadRequestException('Thông tin cây hoặc lô không hợp lệ.');
      fields[key] = value.trim();
    }
    if (fields.kind && !['TREE', 'LOT'].includes(String(fields.kind)))
      throw new BadRequestException('Loại hồ sơ không hợp lệ.');
    for (const [key, max] of [['mapRow', 99], ['mapColumn', 12]] as const) {
      if (!(key in body)) continue;
      const value = body[key];
      if (value !== null && (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max))
        throw new BadRequestException('Vị trí sơ đồ phải có hàng từ 1 đến 99 và cột từ 1 đến 12.');
      fields[key] = value;
    }
    if (fields.expectedHarvestAt && !Number.isFinite(Date.parse(String(fields.expectedHarvestAt))))
      throw new BadRequestException('Ngày thu hoạch không hợp lệ.');
    if ('price' in body) {
      if (typeof body.price !== 'number' || !Number.isFinite(body.price) || body.price <= 0)
        throw new BadRequestException('Giá phải lớn hơn 0.');
      fields.price = body.price;
    }
    if ('imageUrls' in body) {
      if (!Array.isArray(body.imageUrls) || body.imageUrls.length > 10 ||
          body.imageUrls.some((url: unknown) => typeof url !== 'string' || url.length > 2048 ||
            !/^(https?:\/\/|\/images\/)/i.test(url)))
        throw new BadRequestException('Chọn tối đa 10 ảnh hợp lệ.');
      fields.imageUrls = [...new Set(body.imageUrls)];
      fields.imageUrl = body.imageUrls[0] ?? null;
    }
    return fields;
  }

  private validateMapPosition(plot: Record<string, unknown>) {
    if (plot.mapPin && (plot.kind === 'LOT' || plot.parentPlotId))
      throw new BadRequestException('Chỉ cây lẻ có thể ghim trực tiếp trên sơ đồ vườn.');
    if (plot.mapOutline && plot.kind !== 'LOT')
      throw new BadRequestException('Chỉ lô có ranh giới riêng trên sơ đồ vườn.');
    if (Array.isArray(plot.mapOutline) || Array.isArray(plot.mapPin)) {
      const farm = this.store.get('farms', String(plot.farmId));
      const peers = this.store.list('plots', { farmId: plot.farmId })
        .filter((item) => item.id !== plot.id && item.status !== 'REJECTED' && item.status !== 'SKETCH_REMOVED');
      const points = (plot.mapOutline ?? [plot.mapPin]) as [number, number][];
      if (farm.mapOutline && points.some((point) => !containsPoint(farm.mapOutline, point)))
        throw new BadRequestException('Đặt các điểm bên trong ranh giới vườn.');
      const pin = plot.mapPin as [number, number] | undefined;
      if (pin && peers.some((item) => item.kind === 'LOT' ?
          containsPoint(item.mapOutline, pin) :
          Array.isArray(item.mapPin) && item.mapPin[0] === pin[0] && item.mapPin[1] === pin[1]))
        throw new BadRequestException('Chọn vị trí cây lẻ bên ngoài các lô và chưa có cây.');
      if (plot.mapOutline && peers.some((item) => Array.isArray(item.mapPin) &&
          containsPoint(plot.mapOutline, item.mapPin as [number, number])))
        throw new BadRequestException('Ranh giới lô đang bao quanh một cây lẻ.');
    }
    if (plot.mapRow == null && plot.mapColumn == null) return;
    if (plot.mapRow == null || plot.mapColumn == null)
      throw new BadRequestException('Nhập cả hàng và cột, hoặc để trống cả hai.');
    const occupied = this.store.findOne('plots', (item) =>
      item.id !== plot.id && item.status !== 'REJECTED' && item.farmId === plot.farmId &&
      (item.kind ?? 'TREE') === (plot.kind ?? 'TREE') &&
      (item.parentPlotId ?? null) === (plot.parentPlotId ?? null) &&
      item.mapRow === plot.mapRow && item.mapColumn === plot.mapColumn);
    if (occupied) throw new BadRequestException('Vị trí này đã có cây hoặc lô.');
  }

  private parentPlot(body: Record<string, unknown>, farmerId: string, current?: Entity) {
    const parentPlotId = 'parentPlotId' in body ? body.parentPlotId : current?.parentPlotId;
    if (parentPlotId == null || parentPlotId === '') return null;
    if (typeof parentPlotId !== 'string' || parentPlotId === current?.id ||
        (body.kind ?? current?.kind ?? 'TREE') !== 'TREE')
      throw new BadRequestException('Chỉ có thể xếp cây vào một lô');
    const parent = this.store.get('plots', parentPlotId);
    this.assertOwnsPlot(farmerId, parent.id);
    if (parent.kind !== 'LOT' || parent.farmId !== (body.farmId ?? current?.farmId))
      throw new BadRequestException('Lô phải thuộc cùng vườn');
    if (parent.status !== 'AVAILABLE' && parent.status !== 'PENDING_APPROVAL')
      throw new BadRequestException('Chỉ thêm cây vào lô đang chờ duyệt hoặc đang mở nhận nuôi');
    return parent.id;
  }

  @Post('plots')
  createPlot(
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    this.store.requireFields(body, ['farmId', 'cropType', 'season', 'price']);
    this.assertOwnsFarm(farmer.id, String(body.farmId));
    const fields: Record<string, unknown> = {
      ...this.plotFields(body),
      parentPlotId: this.parentPlot(body, farmer.id),
      status: 'PENDING_APPROVAL',
    };
    this.validateMapPosition(fields);
    const count = this.readTreeCount(body.treeCount, fields.kind);
    const result = this.submitPlot(fields, farmer.id);
    if (count !== undefined) this.addLotTrees(result.plot, [], count);
    return count === undefined ? result : { ...result, plot: { ...result.plot, treeCount: count } };
  }

  private lotTrees(id: string) {
    return this.store.list('plots', { parentPlotId: id }).filter((tree) =>
      tree.status !== 'REJECTED' && !String(tree.status).startsWith('SKETCH_'));
  }

  private readTreeCount(value: unknown, kind: unknown) {
    if (value === undefined) return undefined;
    if (kind !== 'LOT' || typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 1000)
      throw new BadRequestException('Nhập tổng số cây trong lô từ 1 đến 1.000.');
    return value;
  }

  private addLotTrees(lot: Entity, current: Entity[], count: number) {
    const existingPrice = current.find((tree) => typeof tree.price === 'number' && tree.price > 0)?.price;
    const price = existingPrice ?? Math.max(1, Math.round(Number(lot.price) / count));
    const siblingNames = new Set(this.store.list('plots', { parentPlotId: lot.id }).map((tree) => tree.name));
    let index = 1;
    for (let offset = current.length; offset < count; offset++) {
      let name: string;
      do { name = `Cây ${String(index++).padStart(2, '0')}`; } while (siblingNames.has(name));
      this.store.create('plots', {
        name, kind: 'TREE', farmId: lot.farmId, parentPlotId: lot.id,
        cropType: lot.cropType, season: lot.season, expectedHarvestAt: lot.expectedHarvestAt,
        price, imageUrl: lot.imageUrl, managedByLotCount: true, status: lot.status,
      });
    }
  }

  private submitPlot(fields: Record<string, unknown>, farmerId: string) {
    const plot = this.store.create('plots', fields);
    return { plot, approval: this.createPlotApproval(plot.id, farmerId) };
  }

  private createPlotApproval(plotId: string, farmerId: string) {
    return this.store.create('approvals', {
      type: 'PLOT',
      resourceId: plotId,
      submittedBy: farmerId,
      status: 'PENDING',
    });
  }

  @Post('plots/:id/tree-grid')
  createTreeGrid(@Param('id') id: string, @Body() body: Record<string, unknown>, @CurrentUser() farmer: Entity) {
    this.assertOwnsPlot(farmer.id, id);
    const lot = this.store.get('plots', id);
    const { count, columns, price, prefix, requestId } = body;
    const draft = body.draft === true;
    if (lot.kind !== 'LOT' || !['AVAILABLE', 'PENDING_APPROVAL', ...(draft ? ['SKETCH_DRAFT'] : [])].includes(String(lot.status)))
      throw new BadRequestException('Chọn lô đang mở hoặc đang chờ duyệt.');
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 120 ||
        typeof columns !== 'number' || !Number.isInteger(columns) || columns < 1 || columns > 12 ||
        (!draft && (typeof price !== 'number' || !Number.isSafeInteger(price) || price < 1)) ||
        typeof prefix !== 'string' || !prefix.trim() || prefix.length > 60 ||
        typeof requestId !== 'string' || !/^[a-z0-9-]{16,64}$/i.test(requestId))
      throw new BadRequestException('Nhập 1–120 cây, 1–12 cây mỗi hàng, mã và giá mỗi cây.');
    const trees = this.store.list('plots', { parentPlotId: id }).filter((tree) => tree.status !== 'SKETCH_REMOVED');
    const previous = trees.filter((tree) => tree.gridRequestId === requestId);
    if (previous.length) return { count: previous.length };
    const firstRow = Math.max(0, ...trees.map((tree) => Number(tree.mapRow ?? 0))) + 1;
    if (firstRow + Math.ceil(count / columns) - 1 > 99)
      throw new BadRequestException('Lô không còn đủ hàng trên sơ đồ.');
    const usedNames = new Set(trees.map((tree) => tree.name));
    let index = 1;
    for (let offset = 0; offset < count; offset++) {
      let name: string;
      do { name = `${prefix.trim()}-${String(index++).padStart(2, '0')}`; } while (usedNames.has(name));
      const fields = {
        farmId: lot.farmId, parentPlotId: id, gridRequestId: requestId, kind: 'TREE',
        status: draft ? 'SKETCH_DRAFT' : 'PENDING_APPROVAL', name, cropType: lot.cropType, season: lot.season,
        ...(draft ? {} : { price }), expectedHarvestAt: lot.expectedHarvestAt, imageUrl: lot.imageUrl,
        mapRow: firstRow + Math.floor(offset / columns), mapColumn: offset % columns + 1,
      };
      if (draft) this.store.create('plots', fields);
      else this.submitPlot(fields, farmer.id);
    }
    return { count };
  }

  @Patch('plots/:id')
  updatePlot(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    this.assertOwnsPlot(farmer.id, id);
    const current = this.store.get('plots', id);
    if (current.status === 'SKETCH_REMOVED')
      throw new BadRequestException('Bản phác thảo này đã được xóa.');
    const fields = this.plotFields(body);
    delete fields.farmId;
    if ('parentPlotId' in body || (fields.kind && fields.kind !== current.kind)) {
      if (['RESERVED', 'ADOPTED', 'GROWING', 'HARVESTED'].includes(String(current.status)))
        throw new BadRequestException('Không đổi cấu trúc cây/lô đang được nhận nuôi');
      if (current.kind === 'LOT' && fields.kind === 'TREE' &&
          this.store.findOne('plots', (plot) => plot.parentPlotId === id))
        throw new BadRequestException('Lô đang có cây');
      const parentPlotId = this.parentPlot(fields.kind ? { ...body, farmId: current.farmId, kind: fields.kind } : { ...body, farmId: current.farmId }, farmer.id, current);
      fields.parentPlotId = parentPlotId;
      if (parentPlotId || fields.kind === 'LOT') fields.mapPin = null;
      if (fields.kind === 'TREE') fields.mapOutline = null;
    }
    const updated = { ...current, ...fields };
    this.validateMapPosition(updated);
    const count = this.readTreeCount(body.treeCount, updated.kind);
    const trees = count === undefined ? [] : this.lotTrees(id);
    if (count !== undefined && count < trees.length)
      throw new BadRequestException('Không giảm số cây của lô bằng ô tổng số cây.');
    if (count !== undefined && count > trees.length &&
        !['PENDING_APPROVAL', 'AVAILABLE', 'SKETCH_DRAFT'].includes(String(current.status)))
      throw new BadRequestException('Chỉ thêm cây khi lô đang chờ duyệt hoặc đang mở nhận nuôi.');
    if (current.status !== 'SKETCH_DRAFT') {
      const plot = this.store.update('plots', id, fields);
      if (count === undefined) return plot.kind === 'LOT' ? { ...plot, treeCount: this.lotTrees(id).length } : plot;
      this.addLotTrees(plot, trees, count);
      return { ...plot, treeCount: count };
    }
    this.store.requireFields({ ...current, ...fields }, ['cropType', 'season', 'price']);
    const plot = this.store.update('plots', id, { ...fields, status: 'PENDING_APPROVAL' });
    this.createPlotApproval(id, farmer.id);
    if (count === undefined) return plot;
    this.addLotTrees(plot, trees, count);
    return { ...plot, treeCount: count };
  }

  @Get('livestreams')
  @Paginated('farmer-portal.livestreams')
  livestreams(
    @CurrentUser() farmer: Entity,
    @Query() query: Record<string, string>,
  ) {
    const { q, status, ...filters } = query;
    return this.store.list('liveStreams', { ...filters, farmerId: farmer.id }).filter(
      (item) => item.farmerId === farmer.id && (!status || item.status === status) && matchesListSearch(q, item.id, item.title),
    );
  }

  @Post('livestreams')
  createLivestream(
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    this.store.requireFields(body, ['farmId', 'title', 'streamUrl']);
    this.assertOwnsFarm(farmer.id, String(body.farmId));
    const livestream = this.store.create('liveStreams', {
      ...body,
      farmerId: farmer.id,
      status: 'PENDING_APPROVAL',
      viewerCount: 0,
    });
    const approval = this.store.create('approvals', {
      type: 'LIVESTREAM',
      resourceId: livestream.id,
      submittedBy: farmer.id,
      status: 'PENDING',
    });
    return { livestream, approval };
  }

  @Patch('livestreams/:id')
  updateLivestream(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    const livestream = this.store.get('liveStreams', id);
    if (livestream.farmerId !== farmer.id)
      throw new ForbiddenException('Livestream does not belong to this farmer');
    return this.store.update('liveStreams', id, body);
  }

  @Get('wallet')
  wallet(@CurrentUser() farmer: Entity) {
    const entries = this.store.list('walletEntries', { farmerId: farmer.id }).filter((item) => item.farmerId === farmer.id);
    return {
      balance: farmerWalletBalance(entries),
      entries: entries.map((entry) => {
        const order = this.store.findOne('orders', (item) => item.id === entry.orderId);
        return { ...entry, orderCode: order?.orderCode ?? order?.code };
      }),
      payouts: this.store.list('payouts', { farmerId: farmer.id }).filter((item) => item.farmerId === farmer.id),
    };
  }

  @Post('wallet/payouts')
  requestPayout(
    @Body() body: Record<string, unknown>,
    @CurrentUser() farmer: Entity,
  ) {
    this.store.requireFields(body, ['amount', 'bankAccount']);
    return this.store.create('payouts', {
      ...body,
      farmerId: farmer.id,
      status: 'REQUESTED',
    });
  }

  @Get('reports')
  reports(@CurrentUser() farmer: Entity) {
    const plots = this.farmerPlots(farmer.id);
    const plotIds = new Set(plots.map((item) => item.id));
    const orders = this.store
      .list('orders')
      .filter((item) => plotIds.has(String(item.plotId)));
    const diaries = this.store.list('diaries', { farmerId: farmer.id });
    const harvests = this.store.list('harvests', { farmerId: farmer.id });
    return {
      totalRevenue: orders
        .filter(
          (item) => !['CANCELLED', 'REFUNDED'].includes(String(item.status)),
        )
        .reduce((sum, item) => sum + Number(item.total), 0),
      actualYieldKg: harvests.reduce(
        (sum, item) => sum + Number(item.actualYieldKg),
        0,
      ),
      diaryUpdates: diaries.length,
      completedOrders: orders.filter((item) => item.status === 'COMPLETED')
        .length,
      plots,
    };
  }

  private buildTasks(farmerId: string, orders: Entity[], plots: Entity[]) {
    const tasks: Record<string, unknown>[] = [];
    for (const order of orders.filter((item) => item.status === 'PAID'))
      tasks.push({
        type: 'CONFIRM_ORDER',
        orderId: order.id,
        priority: 'HIGH',
      });
    for (const plot of plots.filter((item) => item.status === 'GROWING')) {
      const updates = this.store.list('diaries', {
        farmerId,
        plotId: plot.id,
      }).length;
      if (updates < 3)
        tasks.push({
          type: 'UPDATE_DIARY',
          plotId: plot.id,
          updatesThisWeek: updates,
        });
    }
    return tasks;
  }
}
