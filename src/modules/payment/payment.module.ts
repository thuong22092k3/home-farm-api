import { Module } from '@nestjs/common';
import { PaymentController } from './payment.controller.js';

@Module({ controllers: [PaymentController] })
export class PaymentModule {}
