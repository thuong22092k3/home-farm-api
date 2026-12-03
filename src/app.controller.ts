import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { PlatformPostgres } from './platform/platform-postgres.service.js';
import { AppService } from './app.service.js';

@Controller()
export class AppController {
  constructor(
    private readonly appService: AppService,
    private readonly postgres: PlatformPostgres,
  ) {}

  @Get('health/live')
  live() {
    return { status: 'ok' };
  }

  @Get('health/ready')
  async ready() {
    if (!this.postgres.enabled)
      throw new ServiceUnavailableException('PostgreSQL is not configured');
    try {
      await this.postgres.ready();
      return { status: 'ok', database: 'postgresql' };
    } catch {
      throw new ServiceUnavailableException('PostgreSQL is unavailable');
    }
  }

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }
}
