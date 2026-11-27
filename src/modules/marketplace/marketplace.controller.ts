import { Paginated } from '../../platform/pagination.js';
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { PlatformStore } from '../../platform/platform-store.service.js';

@Controller()
export class MarketplaceController {
  constructor(private readonly store: PlatformStore) {}
  @Post('reviews')
  review(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, ['customerId', 'orderId', 'rating']);
    return this.store.create('reviews', body);
  }
  @Get('reviews')
  @Paginated('marketplace.reviews')
  reviews(@Query() query: Record<string, string>) {
    return this.store.list('reviews', query);
  }
  @Post('market-listings')
  listing(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, ['sellerId', 'title', 'quantity', 'mode']);
    return this.store.create('marketListings', { ...body, status: 'ACTIVE' });
  }
  @Get('market-listings')
  @Paginated('marketplace.market-listings')
  listings(@Query() query: Record<string, string>) {
    return this.store.list('marketListings', query);
  }
  @Patch('market-listings/:id')
  update(@Param('id') id: string, @Body() body: Record<string, unknown>) {
    return this.store.update('marketListings', id, body);
  }
}
