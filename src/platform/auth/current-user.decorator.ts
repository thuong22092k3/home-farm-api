import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Entity } from '../domain.js';

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): Entity =>
    context.switchToHttp().getRequest<{ user: Entity }>().user,
);
