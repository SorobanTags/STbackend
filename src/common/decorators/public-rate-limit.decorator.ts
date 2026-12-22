import { applyDecorators, SetMetadata, UseGuards } from '@nestjs/common';
import { PublicRateLimitGuard } from '../guards/public-rate-limit.guard';

export const PUBLIC_RATE_LIMIT_KEY = 'public-rate-limit';

export interface PublicRateLimitOptions {
  /** Max requests per client IP per window for this route group. Defaults to PUBLIC_RATE_LIMIT_MAX. */
  limit?: number;
  /** Window length in milliseconds. Defaults to PUBLIC_RATE_LIMIT_WINDOW_MS. */
  windowMs?: number;
  /**
   * Bucket name. Routes sharing a name share one budget per IP;
   * defaults to `<Controller>.<handler>` so every route has its own budget.
   */
  name?: string;
}

/**
 * Issue #183 — per-IP rate limit for public (unauthenticated) endpoints.
 *
 * Add it to a handler (or controller) that is reachable without a JWT:
 *
 *   @Get('verify/:id')
 *   @PublicRateLimit({ limit: 20 })
 *   verify(...) {}
 *
 * It layers on top of the global per-IP middleware (#71) and role throttler
 * (#72) with a tighter, per-route budget. Configuration: see docs/RATE_LIMITING.md.
 */
export function PublicRateLimit(
  options: PublicRateLimitOptions = {},
): MethodDecorator & ClassDecorator {
  return applyDecorators(
    SetMetadata(PUBLIC_RATE_LIMIT_KEY, options),
    UseGuards(PublicRateLimitGuard),
  );
}
