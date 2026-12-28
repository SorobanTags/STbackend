// public-rate-limit.guard.ts
// Issue #183 — per-IP, per-route rate limiting for public endpoints.
import { CanActivate, ExecutionContext, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Request, Response } from 'express';
import {
  PUBLIC_RATE_LIMIT_KEY,
  PublicRateLimitOptions,
} from '../decorators/public-rate-limit.decorator';

interface Bucket {
  count: number;
  resetAt: number;
}

export const PUBLIC_RATE_LIMIT_DEFAULTS = {
  windowMs: 60_000,
  max: 30,
  maxBuckets: 10_000,
} as const;

/**
 * Buckets live in one process-wide map so every controller that uses the guard
 * shares the same store (Nest creates one guard instance per module).
 * Note: state is per process; with N replicas the effective limit is N x max
 * unless the load balancer pins clients (see docs/RATE_LIMITING.md).
 */
const store = new Map<string, Bucket>();

/** Test helper: clears all counters. */
export function resetPublicRateLimitStore(): void {
  store.clear();
}

/** Positive integer from config, otherwise the default (never throws, never disables silently). */
function positiveInt(raw: unknown, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

@Injectable()
export class PublicRateLimitGuard implements CanActivate {
  private readonly logger = new Logger(PublicRateLimitGuard.name);
  private readonly enabled: boolean;
  private readonly windowMs: number;
  private readonly max: number;
  private readonly maxBuckets: number;

  constructor(
    private readonly config: ConfigService,
    private readonly reflector: Reflector,
  ) {
    // Fail-safe: enabled unless explicitly turned off with the literal "false".
    this.enabled =
      String(this.config.get('PUBLIC_RATE_LIMIT_ENABLED', 'true')).toLowerCase() !== 'false';
    this.windowMs = positiveInt(
      this.config.get('PUBLIC_RATE_LIMIT_WINDOW_MS'),
      PUBLIC_RATE_LIMIT_DEFAULTS.windowMs,
    );
    this.max = positiveInt(this.config.get('PUBLIC_RATE_LIMIT_MAX'), PUBLIC_RATE_LIMIT_DEFAULTS.max);
    this.maxBuckets = positiveInt(
      this.config.get('PUBLIC_RATE_LIMIT_MAX_BUCKETS'),
      PUBLIC_RATE_LIMIT_DEFAULTS.maxBuckets,
    );
  }

  canActivate(context: ExecutionContext): boolean {
    if (!this.enabled) return true;

    const options =
      this.reflector.getAllAndOverride<PublicRateLimitOptions | undefined>(
        PUBLIC_RATE_LIMIT_KEY,
        [context.getHandler(), context.getClass()],
      ) ?? {};

    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    const limit = positiveInt(options.limit, this.max);
    const windowMs = positiveInt(options.windowMs, this.windowMs);
    const name =
      options.name ?? `${context.getClass().name}.${context.getHandler().name}`;
    const ip = req.ip || 'unknown';
    const key = `${name}:${ip}`;
    const now = Date.now();

    this.prune(now);

    let bucket = store.get(key);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowMs };
      store.set(key, bucket);
    }
    bucket.count += 1;

    res.setHeader('X-RateLimit-Limit', limit);
    res.setHeader('X-RateLimit-Remaining', Math.max(0, limit - bucket.count));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));

    if (bucket.count > limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', retryAfterSeconds);
      this.logger.warn(
        `Public rate limit exceeded: route=${name} ip=${ip} ${bucket.count}/${limit}`,
      );
      res.status(429).json({
        success: false,
        statusCode: 429,
        error: 'Too Many Requests',
        message: 'Too many requests to this public endpoint. Please try again later.',
        retryAfterSeconds,
      });
      return false;
    }

    return true;
  }

  /** Drop expired buckets, then evict the oldest if the map is still over its cap. */
  private prune(now: number): void {
    if (store.size < this.maxBuckets) return;
    for (const [key, bucket] of store) {
      if (now >= bucket.resetAt) store.delete(key);
    }
    if (store.size >= this.maxBuckets) {
      const oldest = [...store.entries()].sort((a, b) => a[1].resetAt - b[1].resetAt);
      for (const [key] of oldest.slice(0, store.size - this.maxBuckets + 1)) store.delete(key);
    }
  }
}
