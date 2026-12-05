import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  UseGuards,
  UseFilters,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import {
  digest,
  hashPassword,
  issueAccessToken,
  newRefreshToken,
  refreshLifetime,
  verifyPassword,
} from '../../platform/auth/credentials.js';
import { PortalAuthGuard } from '../../platform/auth/portal-auth.guard.js';
import { CurrentUser } from '../../platform/auth/current-user.decorator.js';
import { AuthExceptionFilter } from './auth-exception.filter.js';
import { publicUser, type Entity } from '../../platform/domain.js';
import { PlatformStore } from '../../platform/platform-store.service.js';

@Controller('auth')
@UseFilters(AuthExceptionFilter)
export class AuthController {
  constructor(private readonly store: PlatformStore) {}

  @Post('register')
  @Header('Cache-Control', 'no-store')
  async register(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, ['name', 'email', 'password']);
    const password = await hashPassword(this.password(body.password));
    const email = this.email(body.email);
    if (this.store.findOne('users', (user) => this.sameEmail(user.email, email) && user.role === 'CUSTOMER'))
      throw new BadRequestException('Email already exists');
    const user = this.store.create('users', {
      name: body.name,
      email,
      password,
      phone: body.phone,
      role: 'CUSTOMER',
      status: 'ACTIVE',
    });
    return { user: publicUser(user), ...this.createSession(user) };
  }

  @Post('farmer/register')
  async registerFarmer(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, [
      'name',
      'email',
      'password',
      'phone',
      'farmName',
      'region',
    ]);
    const password = await hashPassword(this.password(body.password));
    const email = this.email(body.email);
    if (this.store.findOne('users', (user) => this.sameEmail(user.email, email) && user.role === 'FARMER'))
      throw new BadRequestException('Email already exists');
    const farmer = this.store.create('users', {
      name: body.name,
      email,
      password,
      phone: body.phone,
      role: 'FARMER',
      status: 'PENDING_APPROVAL',
    });
    const partner = this.store.create('partners', {
      name: body.farmName,
      type: body.partnerType ?? 'FARM',
      ownerId: farmer.id,
      region: body.region,
      legalDocuments: body.legalDocuments ?? [],
      certifications: body.certifications ?? [],
      status: 'PENDING_APPROVAL',
    });
    const approval = this.store.create('approvals', {
      type: 'FARMER_REGISTRATION',
      resourceId: farmer.id,
      partnerId: partner.id,
      submittedBy: farmer.id,
      status: 'PENDING',
    });
    return {
      user: publicUser(farmer),
      partner,
      approvalId: approval.id,
      message: 'Farmer registration is waiting for admin approval',
    };
  }

  @Post('login')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  async login(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, ['email', 'password']);
    const password = this.password(body.password);
    const email = this.email(body.email);
    const role = body.role;
    if (role !== undefined && !['CUSTOMER', 'FARMER', 'ADMIN'].includes(String(role)))
      throw new BadRequestException('Invalid login role');
    const candidates = this.store.list('users').filter((item) =>
      this.sameEmail(item.email, email) &&
      (role === undefined || item.role === role || (role === 'ADMIN' && item.role === 'SUPER_ADMIN')),
    );
    const matching: Array<{ user: Entity; hash: string }> = [];
    for (const item of candidates) {
      if (typeof item.password === 'string' && await verifyPassword(password, item.password))
        matching.push({ user: item, hash: item.password });
    }
    if (matching.length !== 1)
      throw new UnauthorizedException(matching.length ? 'Choose a login role' : 'Invalid credentials');
    const [{ user, hash }] = matching;
    if (user.status !== 'ACTIVE')
      throw new UnauthorizedException('Account is not active');
    if (!hash.startsWith('scrypt$'))
      this.store.update('users', user.id, {
        password: await hashPassword(password),
      });
    const data = { user: publicUser(user), ...this.createSession(user) };
    return this.response('login', data);
  }

  @Post('refresh')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  refresh(@Body() body: Record<string, unknown>) {
    const session = this.session(body.refreshToken);
    const user = this.store.findOne('users', ({ id }) => id === session.userId);
    if (!user || user.status !== 'ACTIVE')
      throw new UnauthorizedException('Account is not active');
    const data = {
      accessToken: issueAccessToken(user.id),
      refreshToken: newRefreshToken(),
    };
    this.store.update('authSessions', session.id, {
      tokenDigest: digest(data.refreshToken),
    });
    return this.response('refresh', data);
  }

  @Post('logout')
  @HttpCode(200)
  logout(@Body() body: Record<string, unknown>) {
    const session = this.session(body.refreshToken);
    this.store.update('authSessions', session.id, { revoked: true });
    return this.response('logout', null);
  }

  @Get('me')
  @Header('Cache-Control', 'no-store')
  @UseGuards(PortalAuthGuard)
  me(@CurrentUser() user: Entity) {
    const data = publicUser(user);
    return { ...data, ...this.response('profile-loaded', data) };
  }

  private email(value: unknown) {
    if (typeof value !== 'string' || !value.trim() || value.length > 254)
      throw new BadRequestException('Invalid email');
    return value.trim().toLowerCase();
  }

  private sameEmail(value: unknown, email: string) {
    return typeof value === 'string' && value.trim().toLowerCase() === email;
  }

  private password(value: unknown) {
    if (typeof value !== 'string' || !value.length || value.length > 1024)
      throw new BadRequestException('Invalid password');
    return value;
  }

  private createSession(user: Entity) {
    const accessToken = issueAccessToken(user.id);
    const refreshToken = newRefreshToken();
    this.store.create('authSessions', {
      userId: user.id,
      tokenDigest: digest(refreshToken),
      expiresAt: Date.now() + refreshLifetime,
    });
    return { accessToken, refreshToken };
  }

  private session(token: unknown) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token))
      throw new UnauthorizedException('Invalid refresh token');
    const tokenDigest = digest(token);
    const session = this.store.findOne(
      'authSessions',
      (item) => item.tokenDigest === tokenDigest,
    );
    if (!session || session.revoked || Number(session.expiresAt) <= Date.now())
      throw new UnauthorizedException('Invalid or expired refresh token');
    return session;
  }

  private response<T>(operation: string, data: T) {
    const messageCode = `success.auth.${operation}`;
    return {
      success: true,
      code: 200,
      messageCode,
      message: messageCode,
      data,
      timestamp: Date.now(),
    };
  }
}
