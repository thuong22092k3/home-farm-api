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
    const message = this.store.create('messages', { ...body, readAt: null });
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
    return this.store.list('messages', query);
  }
  @Get('notifications')
  @Paginated('engagement.notifications')
  notifications(@Query() query: Record<string, string>) {
    return this.store.list('notifications', query);
  }
  @Patch('notifications/:id/read')
  read(@Param('id') id: string) {
    return this.store.update('notifications', id, {
      readAt: new Date().toISOString(),
    });
  }
}
