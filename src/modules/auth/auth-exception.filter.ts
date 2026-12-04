import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
} from '@nestjs/common';
import type { Response } from 'express';

@Catch(HttpException)
export class AuthExceptionFilter implements ExceptionFilter {
  catch(error: HttpException, host: ArgumentsHost) {
    const code = error.getStatus();
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(code)
      .json({
        success: false,
        code,
        messageCode: `error.auth.${code}`,
        message: error.message,
        timestamp: Date.now(),
      });
  }
}
