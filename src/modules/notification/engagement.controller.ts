import { Paginated } from '../../platform/pagination.js';
import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../../platform/auth/current-user.decorator.js';
import { PortalAuthGuard } from '../../platform/auth/portal-auth.guard.js';
import type { Entity } from '../../platform/domain.js';
import { PlatformStore } from '../../platform/platform-store.service.js';

@Controller()
export class EngagementController {
  constructor(private readonly store: PlatformStore) {}

  @Post('interactions')
  interact(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, [
      'userId',
      'targetType',
      'targetId',
      'type',
    ]);
    return this.store.create('interactions', body);
  }
  @Get('interactions')
  @Paginated('engagement.interactions')
  interactions(@Query() query: Record<string, string>) {
    return this.store.list('interactions', query);
  }
  @Post('messages')
  message(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, ['senderId', 'recipientId', 'content']);
    const message = this.store.create('messages', { ...body, scope: 'DIRECT', readAt: null });
    this.store.notify(
      String(body.recipientId),
      'NEW_MESSAGE',
      'Bạn có tin nhắn mới',
      { messageId: message.id },
    );
    return message;
  }
  @Get('messages')
  @Paginated('engagement.messages')
  messages(@Query() query: Record<string, string>) {
    return this.store.list('messages', query).filter((message) => message.scope !== 'ORDER');
  }
  @Get('notifications')
  @Paginated('engagement.notifications')
  notifications(@Query() query: Record<string, string>) {
    return this.store.list('notifications', query);
  }
  @Get('notifications/unread-count')
  @UseGuards(PortalAuthGuard)
  unreadCount(@CurrentUser() user: Entity) {
    return {
      count: this.store.list('notifications').filter(
        (notification) => notification.userId === user.id && !notification.readAt,
      ).length,
    };
  }

  @Patch('notifications/read-all')
  @UseGuards(PortalAuthGuard)
  readAll(@CurrentUser() user: Entity) {
    const unread = this.store.list('notifications').filter(
      (notification) => notification.userId === user.id && !notification.readAt,
    );
    const readAt = new Date().toISOString();
    for (const notification of unread) {
      this.store.update('notifications', notification.id, { readAt });
    }
    return { updatedCount: unread.length, readAt };
  }

  @Patch('notifications/:id/read')
  @UseGuards(PortalAuthGuard)
  read(@Param('id') id: string, @CurrentUser() user: Entity) {
    const notification = this.store.get('notifications', id);
    if (notification.userId !== user.id)
      throw new NotFoundException('Notification not found');
    if (notification.readAt) return notification;
    return this.store.update('notifications', id, {
      readAt: new Date().toISOString(),
    });
  }
}
