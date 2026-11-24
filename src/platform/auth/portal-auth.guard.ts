import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { PlatformStore } from '../platform-store.service.js';

type PortalRequest = {
  headers: Record<string, string | string[] | undefined>;
  user?: Record<string, unknown>;
};

@Injectable()
export class PortalAuthGuard implements CanActivate {
  constructor(private readonly store: PlatformStore) {}

  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<PortalRequest>();
    const authorization = request.headers.authorization;
    const bearer = Array.isArray(authorization)
      ? authorization[0]
      : authorization;
    const tokenUserId = bearer?.startsWith('Bearer ')
      ? bearer.slice(7).split('.')[0]
      : undefined;
    const headerUserId = request.headers['x-user-id'];
    const userId =
      tokenUserId ??
      (Array.isArray(headerUserId) ? headerUserId[0] : headerUserId);

    if (!userId) throw new UnauthorizedException('Authentication required');
    const user = this.store.findOne('users', (item) => item.id === userId);
    if (!user || user.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is not active');
    }
    request.user = user;
    return true;
  }
}
