import { applyDecorators, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { RoleThrottlerGuard } from '../guards/role-throttler.guard';

/**
 * Shared throttling wiring for auth-adjacent controllers (2FA, OTP, sessions).
 *
 * Composes the rate-limit policy (`@Throttle`) with the role-aware throttler
 * guard (`RoleThrottlerGuard`) so the configuration stays consistent across
 * every sensitive auth controller instead of being copy-pasted per file.
 *
 * Defaults preserve the existing auth rate-limit policy. Callers may override
 * the limit/ttl when a specific endpoint needs a different budget.
 *
 * Login endpoints additionally enforce per-account and per-IP lockout with
 * exponential backoff (see `LoginLockoutService`); the throttler budget here
 * remains the first line of defense for credential stuffing bursts.
 */
export function AuthSensitiveThrottle(
  limit = 5,
  ttl = 60_000,
): MethodDecorator & ClassDecorator {
  return applyDecorators(
    Throttle({ default: { limit, ttl } }),
    UseGuards(RoleThrottlerGuard),
  );
}

/**
 * Throttling wiring for public, unauthenticated endpoints (e.g. certificate
 * verification). Applies the same `@Throttle` + `RoleThrottlerGuard` policy as
 * auth-sensitive routes so public endpoints share one consistent budget
 * configuration, but with a more generous default suited to third-party
 * verification lookups.
 */
export function PublicThrottle(
  limit = 30,
  ttl = 60_000,
): MethodDecorator & ClassDecorator {
  return applyDecorators(
    Throttle({ default: { limit, ttl } }),
    UseGuards(RoleThrottlerGuard),
  );
}
