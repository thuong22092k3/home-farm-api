import { Paginated } from '../../platform/pagination.js';
import {
  Body,
  Controller,
  Get,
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

@Controller('livestreams')
export class LivestreamController {
  constructor(private readonly store: PlatformStore) {}
  @Post()
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('FARMER')
  create(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, [
      'farmerId',
      'farmId',
      'title',
      'streamUrl',
    ]);
    return this.store.create('liveStreams', {
      ...body,
      status: 'SCHEDULED',
      plotIds: body.plotIds ?? [],
      viewerCount: 0,
    });
  }
  @Get()
  @Paginated('livestream.list')
  list(@Query() query: Record<string, string>) {
    return this.store.list('liveStreams', query);
  }
  @Get(':id')
  get(@Param('id') id: string) {
    return this.store.get('liveStreams', id);
  }
  @Patch(':id/status')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('FARMER', 'ADMIN')
  status(@Param('id') id: string, @Body() body: Record<string, unknown>) {
    return this.store.update('liveStreams', id, body);
  }
  @Post(':id/offers')
  @UseGuards(PortalAuthGuard, RolesGuard)
  @Roles('FARMER')
  offer(@Param('id') id: string, @Body() body: Record<string, unknown>) {
    const stream = this.store.get('liveStreams', id);
    const offers = [
      ...((stream.offers as Record<string, unknown>[] | undefined) ?? []),
      { ...body, id: crypto.randomUUID(), createdAt: new Date().toISOString() },
    ];
    return this.store.update('liveStreams', id, { offers });
  }
}
