import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as Sentry from '@sentry/node';
import { Request, Response } from 'express';

const PRISMA_ERROR_STATUS: Record<string, HttpStatus> = {
  P2002: HttpStatus.CONFLICT,
  P2025: HttpStatus.NOT_FOUND,
  P2003: HttpStatus.BAD_REQUEST,
};

const PRISMA_ERROR_MESSAGE: Record<string, string> = {
  P2002: 'A record with this value already exists',
  P2025: 'The requested record was not found',
  P2003: 'The request references a related record that does not exist',
};

const QUOTA_EXCEEDED_CODE = 'UPLOAD_QUOTA_EXCEEDED';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const { status, body } = this.resolve(exception);

    if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      Sentry.captureException(exception, {
        tags: {
          endpoint: `${request.baseUrl ?? ''}${request.route?.path ?? request.path ?? request.url}`,
          method: request.method,
        },
      });
    }

    response.status(status).json({
      ...body,
      statusCode: status,
      path: request.path ?? request.url,
      timestamp: new Date().toISOString(),
    });
  }

  private resolve(exception: unknown): { status: number; body: object } {
    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      const status = PRISMA_ERROR_STATUS[exception.code];
      if (status) {
        return {
          status,
          body: { message: PRISMA_ERROR_MESSAGE[exception.code] },
        };
      }
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const normalized = typeof body === 'string' ? { message: body } : body;
      return { status, body: this.normalizeQuotaError(status, normalized) };
    }

    this.logger.error(
      exception instanceof Error ? exception.stack : String(exception),
    );

    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      body: { message: 'Internal server error' },
    };
  }

  private normalizeQuotaError(status: number, body: object): object {
    if (status !== HttpStatus.PAYLOAD_TOO_LARGE && status !== HttpStatus.FORBIDDEN) {
      return body;
    }

    const payload = body as { code?: string; message?: unknown };
    if (payload.code !== QUOTA_EXCEEDED_CODE) {
      return body;
    }

    const message =
      typeof payload.message === 'string' && payload.message.length > 0
        ? payload.message
        : 'Upload storage quota exceeded. Delete existing uploads or contact an administrator to increase your quota.';

    return {
      ...payload,
      code: QUOTA_EXCEEDED_CODE,
      message,
    };
  }
}
