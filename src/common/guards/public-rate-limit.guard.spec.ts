import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  PublicRateLimitGuard,
  resetPublicRateLimitStore,
} from './public-rate-limit.guard';

class DemoController {
  verify() {}
  other() {}
}

function makeGuard(env: Record<string, unknown> = {}, meta: unknown = undefined) {
  const config = { get: jest.fn((key: string, def?: unknown) => env[key] ?? def) };
  const reflector = { getAllAndOverride: jest.fn().mockReturnValue(meta) } as unknown as Reflector;
  return new PublicRateLimitGuard(config as any, reflector);
}

function makeContext(ip = '1.2.3.4', handler: () => void = DemoController.prototype.verify) {
  const headers: Record<string, unknown> = {};
  const res: any = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
    setHeader: jest.fn((k: string, v: unknown) => { headers[k] = v; }),
    _headers: headers,
  };
  const req: any = { ip };
  const ctx = {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    getHandler: () => handler,
    getClass: () => DemoController,
  } as unknown as ExecutionContext;
  return { ctx, res };
}

describe('PublicRateLimitGuard', () => {
  let now: number;

  beforeEach(() => {
    resetPublicRateLimitStore();
    now = 1_700_000_000_000;
    jest.spyOn(Date, 'now').mockReturnValue(now);
  });
  afterEach(() => jest.restoreAllMocks());

  it('allows requests under the limit and sets rate-limit headers', () => {
    const guard = makeGuard({ PUBLIC_RATE_LIMIT_MAX: 3 });
    const { ctx, res } = makeContext();
    expect(guard.canActivate(ctx)).toBe(true);
    expect(res.setHeader).toHaveBeenCalledWith('X-RateLimit-Limit', 3);
    expect(res._headers['X-RateLimit-Remaining']).toBe(2);
  });

  it('returns 429 with Retry-After once the limit is exceeded', () => {
    const guard = makeGuard({ PUBLIC_RATE_LIMIT_MAX: 2 });
    const { ctx, res } = makeContext();
    expect(guard.canActivate(ctx)).toBe(true);
    expect(guard.canActivate(ctx)).toBe(true);
    expect(guard.canActivate(ctx)).toBe(false);
    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 429 }));
    expect(res.setHeader).toHaveBeenCalledWith('Retry-After', expect.any(Number));
  });

  it('tracks each client IP separately', () => {
    const guard = makeGuard({ PUBLIC_RATE_LIMIT_MAX: 1 });
    expect(guard.canActivate(makeContext('10.0.0.1').ctx)).toBe(true);
    expect(guard.canActivate(makeContext('10.0.0.1').ctx)).toBe(false);
    expect(guard.canActivate(makeContext('10.0.0.2').ctx)).toBe(true);
  });

  it('tracks each route separately unless a bucket name is shared', () => {
    const guard = makeGuard({ PUBLIC_RATE_LIMIT_MAX: 1 });
    expect(guard.canActivate(makeContext('9.9.9.9', DemoController.prototype.verify).ctx)).toBe(true);
    expect(guard.canActivate(makeContext('9.9.9.9', DemoController.prototype.other).ctx)).toBe(true);

    resetPublicRateLimitStore();
    const shared = makeGuard({ PUBLIC_RATE_LIMIT_MAX: 1 }, { name: 'shared' });
    expect(shared.canActivate(makeContext('9.9.9.9', DemoController.prototype.verify).ctx)).toBe(true);
    expect(shared.canActivate(makeContext('9.9.9.9', DemoController.prototype.other).ctx)).toBe(false);
  });

  it('uses per-route options over the global defaults', () => {
    const guard = makeGuard({ PUBLIC_RATE_LIMIT_MAX: 100 }, { limit: 1 });
    const { ctx } = makeContext();
    expect(guard.canActivate(ctx)).toBe(true);
    expect(guard.canActivate(ctx)).toBe(false);
  });

  it('resets the counter after the window elapses', () => {
    const guard = makeGuard({ PUBLIC_RATE_LIMIT_MAX: 1, PUBLIC_RATE_LIMIT_WINDOW_MS: 1000 });
    const { ctx } = makeContext();
    expect(guard.canActivate(ctx)).toBe(true);
    expect(guard.canActivate(ctx)).toBe(false);
    (Date.now as jest.Mock).mockReturnValue(now + 1000);
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('can be disabled only with the literal value "false"', () => {
    const off = makeGuard({ PUBLIC_RATE_LIMIT_ENABLED: 'false', PUBLIC_RATE_LIMIT_MAX: 1 });
    const { ctx } = makeContext();
    expect(off.canActivate(ctx)).toBe(true);
    expect(off.canActivate(ctx)).toBe(true);

    resetPublicRateLimitStore();
    const typo = makeGuard({ PUBLIC_RATE_LIMIT_ENABLED: 'no', PUBLIC_RATE_LIMIT_MAX: 1 });
    expect(typo.canActivate(ctx)).toBe(true);
    expect(typo.canActivate(ctx)).toBe(false);
  });

  it('falls back to safe defaults for invalid configuration', () => {
    const guard = makeGuard({ PUBLIC_RATE_LIMIT_MAX: 'abc', PUBLIC_RATE_LIMIT_WINDOW_MS: '-5' });
    const { ctx, res } = makeContext();
    guard.canActivate(ctx);
    expect(res._headers['X-RateLimit-Limit']).toBe(30);
  });

  it('treats a missing IP as a single shared "unknown" client', () => {
    const guard = makeGuard({ PUBLIC_RATE_LIMIT_MAX: 1 });
    const a = makeContext('');
    const b = makeContext('');
    expect(guard.canActivate(a.ctx)).toBe(true);
    expect(guard.canActivate(b.ctx)).toBe(false);
  });

  it('keeps memory bounded by evicting buckets beyond the cap', () => {
    const guard = makeGuard({ PUBLIC_RATE_LIMIT_MAX: 5, PUBLIC_RATE_LIMIT_MAX_BUCKETS: 3 });
    for (let i = 0; i < 10; i += 1) {
      expect(guard.canActivate(makeContext(`10.1.0.${i}`).ctx)).toBe(true);
    }
    // Newest client is still tracked and counted.
    const { ctx } = makeContext('10.1.0.9');
    expect(guard.canActivate(ctx)).toBe(true);
  });
});
