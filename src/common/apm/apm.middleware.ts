import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NextFunction, Request, Response } from 'express';
import { apmRegistry } from './apm.registry';

/**
 * Times every request, including those rejected by guards. Uses the route
 * template rather than the URL so IDs never leak or inflate label cardinality.
 */
@Injectable()
export class ApmMiddleware implements NestMiddleware {
  private readonly logger = new Logger('APM');
  private readonly slowRequestMs: number;

  constructor(config: ConfigService) {
    this.slowRequestMs = Number(config.get('APM_SLOW_REQUEST_MS') ?? 1000);
  }

  use(req: Request, res: Response, next: NextFunction): void {
    const startedAt = process.hrtime.bigint();

    res.once('finish', () => {
      const seconds = Number(process.hrtime.bigint() - startedAt) / 1e9;
      const path = req.route?.path;
      // Middleware mounts are wildcards, so they do not identify a real route.
      const route = typeof path === 'string' && !path.includes('*') ? path : 'unmatched';
      apmRegistry.recordRequest(req.method, route, res.statusCode, seconds);

      if (seconds * 1000 >= this.slowRequestMs) {
        this.logger.warn(
          `Slow request: ${req.method} ${route} ${res.statusCode} ${Math.round(seconds * 1000)}ms`,
        );
      }
    });

    next();
  }
}
