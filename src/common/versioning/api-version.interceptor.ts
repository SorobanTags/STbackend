// api-version.interceptor.ts — issue #186
//
// Global interceptor that:
//  - adds `X-API-Version: v1` to every response;
//  - rejects a request whose `X-API-Version` / `Accept-Version` header asks
//    for a version this deployment doesn't serve (400, listing what is served);
//  - on @Deprecated routes, adds the policy headers and records usage, and
//    after the sunset date answers 410 Gone pointing at the replacement.
import {
  BadRequestException, CallHandler, ExecutionContext, GoneException, Injectable, NestInterceptor,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Observable } from 'rxjs';
import {
  API_DEPRECATION_KEY, API_VERSION_HEADER, DeprecationInfo, deprecationHeaders, resolveApiVersion,
} from './api-version';
import { DeprecationUsageService } from './deprecation-usage.service';

@Injectable()
export class ApiVersionInterceptor implements NestInterceptor {
  readonly version: string;

  constructor(
    private readonly reflector: Reflector,
    private readonly usage: DeprecationUsageService,
    config: ConfigService,
  ) {
    this.version = resolveApiVersion(config.get<string>('API_PREFIX', 'api/v1'));
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const http = context.switchToHttp();
    const req = http.getRequest();
    const res = http.getResponse();

    res.setHeader?.(API_VERSION_HEADER, this.version);

    const requested = this.requestedVersion(req.headers ?? {});
    if (requested && requested !== this.version) {
      throw new BadRequestException({
        message: `API version ${requested} is not served here`,
        supportedVersions: [this.version],
      });
    }

    const info = this.reflector.getAllAndOverride<DeprecationInfo | undefined>(API_DEPRECATION_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (info) {
      const route = `${req.method} ${req.route?.path ?? req.url}`;
      this.usage.record(route, req.headers?.['user-agent'], req.user?.id);
      if (Date.now() >= info.sunsetDate.getTime()) {
        throw new GoneException({
          message: `This endpoint was removed on ${info.sunsetDate.toISOString().slice(0, 10)}`,
          replacement: info.replacement ?? null,
          link: info.link ?? null,
        });
      }
      for (const [name, value] of Object.entries(deprecationHeaders(info))) res.setHeader?.(name, value);
    }

    return next.handle();
  }

  private requestedVersion(headers: Record<string, string | string[] | undefined>): string | null {
    const raw = headers['x-api-version'] ?? headers['accept-version'];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (!value) return null;
    const m = /^v?(\d+)(?:\.\d+)*$/i.exec(value.trim());
    return m ? `v${m[1]}` : value.trim();
  }
}
