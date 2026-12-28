import {
  Injectable,
  NestMiddleware,
  Logger,
} from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';

/**
 * Request/Response Logging Middleware
 * 
 * Logs all incoming HTTP requests and outgoing responses with:
 * - Method, URL, and status code
 * - Response time
 * - Basic request/response details
 */
@Injectable()
export class RequestResponseLoggingMiddleware implements NestMiddleware {
  private readonly logger = new Logger(RequestResponseLoggingMiddleware.name);

  use(req: Request, res: Response, next: NextFunction) {
    const startTime = Date.now();
    const { method, originalUrl, ip } = req;

    // Log incoming request
    this.logger.debug(
      `Incoming: ${method} ${originalUrl} from ${ip}`,
    );

    // Capture the original res.end and res.json
    const originalEnd = res.end;
    const originalJson = res.json;

    // Override res.end to log response
    res.end = function (...args: any[]) {
      const duration = Date.now() - startTime;
      const statusCode = res.statusCode;

      this.logger.debug(
        `Outgoing: ${method} ${originalUrl} ${statusCode} ${duration}ms`,
      );

      return originalEnd.apply(res, args);
    };

    // Override res.json to log JSON responses
    res.json = function (body: any) {
      const duration = Date.now() - startTime;
      const statusCode = res.statusCode;

      this.logger.debug(
        `Outgoing: ${method} ${originalUrl} ${statusCode} ${duration}ms`,
      );

      return originalJson.call(this, body);
    };

    next();
  }
}
