import { Module } from '@nestjs/common';
import { LivestreamController } from './livestream.controller.js';

@Module({ controllers: [LivestreamController] })
export class LivestreamModule {}
