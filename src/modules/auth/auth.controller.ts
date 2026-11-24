import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { publicUser } from '../../platform/domain.js';
import { PlatformStore } from '../../platform/platform-store.service.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly store: PlatformStore) {}

  @Post('register')
  register(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, ['name', 'email', 'password']);
    if (this.store.findOne('users', (user) => user.email === body.email))
      throw new BadRequestException('Email already exists');
    const user = this.store.create('users', {
      name: body.name,
      email: body.email,
      password: body.password,
      phone: body.phone,
      role: 'CUSTOMER',
      status: 'ACTIVE',
    });
    return {
      user: publicUser(user),
      accessToken: `${user.id}.${randomUUID()}`,
    };
  }

  @Post('farmer/register')
  registerFarmer(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, [
      'name',
      'email',
      'password',
      'phone',
      'farmName',
      'region',
    ]);
    if (this.store.findOne('users', (user) => user.email === body.email))
      throw new BadRequestException('Email already exists');
    const farmer = this.store.create('users', {
      name: body.name,
      email: body.email,
      password: body.password,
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
  login(@Body() body: Record<string, unknown>) {
    this.store.requireFields(body, ['email', 'password']);
    const user = this.store.findOne(
      'users',
      (item) => item.email === body.email && item.password === body.password,
    );
    if (!user) throw new BadRequestException('Invalid credentials');
    if (user.status !== 'ACTIVE') {
      throw new UnauthorizedException(`Account status: ${String(user.status)}`);
    }
    return {
      user: publicUser(user),
      accessToken: `${user.id}.${randomUUID()}`,
    };
  }

  @Get('me')
  me(@Headers('x-user-id') userId: string) {
    return publicUser(this.store.get('users', userId));
  }
}
