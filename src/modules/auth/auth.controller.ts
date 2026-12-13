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
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
    if (!name || name.length > 180)
      throw new BadRequestException('Nhập họ và tên, tối đa 180 ký tự.');
    const phoneDigits = phone.replace(/\D/g, '').length;
    if (!/^\+?[0-9][0-9 .()-]{6,24}$/.test(phone) || phoneDigits < 8 || phoneDigits > 15)
      throw new BadRequestException('Nhập số điện thoại hợp lệ.');
    if (body.policyVersion !== 'customer-demo-v1' || body.acceptedPolicies !== true)
      throw new BadRequestException('Xác nhận điều khoản và chính sách hiện hành trước khi đăng ký.');
    const addressFields: Record<string, string> = {};
    for (const [field, max] of [['region', 180], ['address', 240]] as const) {
      const value = body[field];
      if (value === undefined) continue;
      if (typeof value !== 'string' || value.length > max)
        throw new BadRequestException('Tỉnh/thành hoặc địa chỉ không hợp lệ.');
      if (value.trim()) addressFields[field] = value.trim();
    }
    const inputPassword = this.password(body.password);
    if (inputPassword.length < 8)
      throw new BadRequestException('Mật khẩu cần ít nhất 8 ký tự.');
    const email = this.email(body.email);
    const password = await hashPassword(inputPassword);
    if (this.store.findOne('users', (user) => this.sameEmail(user.email, email) && user.role === 'CUSTOMER'))
      throw new BadRequestException('Email already exists');
    const user = this.store.create('users', {
      name,
      email,
      password,
      phone,
      ...addressFields,
      policyVersion: body.policyVersion,
      policiesAcceptedAt: new Date().toISOString(),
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
    const partnerType = body.partnerType === 'HTX' ? 'COOPERATIVE' : body.partnerType ?? 'FARM';
    if (partnerType !== 'FARM' && partnerType !== 'COOPERATIVE')
      throw new BadRequestException('Loại đối tác không hợp lệ.');
    const profile = this.farmerProfile(body);
    const licensePhoto = this.licensePhoto(body.licensePhoto);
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
      type: partnerType,
      ownerId: farmer.id,
      region: body.region,
      ...profile,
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
      ...(licensePhoto ? { licensePhoto } : {}),
    });
    return {
      user: publicUser(farmer),
      partner,
      approvalId: approval.id,
      message: 'Farmer registration is waiting for admin approval',
    };
  }

  private farmerProfile(body: Record<string, unknown>) {
    const fields = {
      address: 240,
      legalName: 180,
      registrationNumber: 50,
      businessDescription: 500,
      contactRole: 100,
      bankName: 120,
      bankAccountHolder: 180,
      bankAccountLast4: 4,
    };
    if (body.policyVersion === undefined && body.licensePhoto === undefined &&
        Object.keys(fields).every((key) => body[key] === undefined))
      return {};
    if (body.policyVersion !== 'demo-v1' || body.acceptedPolicies !== true)
      throw new BadRequestException('Xác nhận bộ điều khoản và chính sách hiện hành trước khi gửi hồ sơ.');
    const profile: Record<string, unknown> = {
      policyVersion: body.policyVersion,
      policiesAcceptedAt: new Date().toISOString(),
    };
    for (const [key, limit] of Object.entries(fields)) {
      const value = body[key];
      if (value === undefined) continue;
      if (typeof value !== 'string' || value.length > limit)
        throw new BadRequestException('Thông tin hồ sơ không hợp lệ.');
      if (value.trim()) profile[key] = value.trim();
    }
    this.store.requireFields(profile, ['address', 'businessDescription']);
    if (profile.bankName || profile.bankAccountHolder || profile.bankAccountLast4) {
      this.store.requireFields(profile, ['bankName', 'bankAccountHolder', 'bankAccountLast4']);
      if (!/^\d{4}$/.test(String(profile.bankAccountLast4)))
        throw new BadRequestException('Chỉ nhập 4 số cuối tài khoản ngân hàng.');
    }
    return profile;
  }

  private licensePhoto(value: unknown) {
    if (value === undefined) return;
    const prefix = 'data:image/jpeg;base64,';
    const maxBytes = 64 * 1024;
    if (typeof value === 'string' && value.startsWith(prefix) &&
        value.length <= prefix.length + 4 * Math.ceil(maxBytes / 3)) {
      const encoded = value.slice(prefix.length);
      const photo = Buffer.from(encoded, 'base64');
      if (photo.length >= 5 && photo.length <= maxBytes && photo.toString('base64') === encoded &&
          photo[0] === 0xff && photo[1] === 0xd8 && photo[2] === 0xff &&
          photo[photo.length - 2] === 0xff && photo[photo.length - 1] === 0xd9)
        return value;
    }
    throw new BadRequestException('Ảnh giấy phép phải là JPEG, tối đa 64 KB sau khi nén.');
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
