import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { authenticatedUserId } from './credentials.js';
import { PlatformStore } from '../platform-store.service.js';

type PortalRequest = {
  headers: Record<string, string | string[] | undefined>;
  user?: Record<string, unknown>;
};

@Injectable()
export class PortalAuthGuard implements CanActivate {
  constructor(private readonly store: PlatformStore) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<PortalRequest>();
    const authorization = request.headers.authorization;
    const bearer = Array.isArray(authorization)
      ? authorization[0]
      : authorization;
    if (!bearer?.startsWith('Bearer '))
      throw new UnauthorizedException('Authentication required');
    const user = await this.store.findUser(authenticatedUserId(bearer.slice(7)));
    if (!user || user.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is not active');
    }
    request.user = user;
    return true;
  }
}
