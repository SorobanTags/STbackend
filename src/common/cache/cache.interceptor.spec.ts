import { CallHandler, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { firstValueFrom, lastValueFrom, of } from 'rxjs';
import { CacheService } from './cache.service';
import { HttpCacheInterceptor } from './cache.interceptor';
import {
  CACHE_NAMESPACE_KEY,
  CACHE_TTL_KEY,
  CACHE_PUBLIC_KEY,
  CACHE_INVALIDATE_KEY,
} from './cache.decorator';

function makeReflector(metadata: Record<string, unknown>): Reflector {
  return {
    getAllAndOverride: (key: string) => metadata[key],
  } as unknown as Reflector;
}

function makeContext(options: {
  user?: { id: string };
  method?: string;
  metadata?: Record<string, unknown>;
} = {}): [ExecutionContext, Record<string, string>] {
  const headers: Record<string, string> = {};
  const request = {
    method: options.method ?? 'GET',
    params: {},
    query: {},
    user: options.user,
  };
  const response = {
    setHeader: (name: string, value: string) => {
      headers[name] = value;
    },
  };
  const ctx = {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;
  return [ctx, headers];
}

function makeHandler(value: unknown): CallHandler {
  return { handle: () => of(value) };
}

describe('HttpCacheInterceptor', () => {
  const key = 'cache:courses:courseId=1&page=2';
  const request = {
    method: 'GET',
    params: { courseId: '1' },
    query: { page: '2' },
  };
  const response = { setHeader: jest.fn() };
  const context = {
    getHandler: jest.fn(),
    getClass: jest.fn(),
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;
  const cache = {
    buildKey: jest.fn().mockReturnValue(key),
    get: jest.fn(),
    set: jest.fn(),
  } as unknown as CacheService;
  const reflector = {
    getAllAndOverride: jest.fn(),
  } as unknown as Reflector;
  let interceptor: HttpCacheInterceptor;

  beforeEach(() => {
    jest.clearAllMocks();
    interceptor = new HttpCacheInterceptor(cache, reflector);
    (reflector.getAllAndOverride as jest.Mock)
      .mockReturnValueOnce('courses')
      .mockReturnValueOnce(30);
  });

  it('returns cached values without invoking the handler', async () => {
    (cache.get as jest.Mock).mockResolvedValue({ items: ['cached'] });
    const next = { handle: jest.fn().mockReturnValue(of({ items: ['fresh'] })) };

    const result = await interceptor.intercept(context, next as CallHandler);

    await expect(firstValueFrom(result)).resolves.toEqual({ items: ['cached'] });
    expect(next.handle).not.toHaveBeenCalled();
    expect(response.setHeader).toHaveBeenCalledWith('X-Cache-Status', 'HIT');
  });

  it('invokes and caches the handler response on a cache miss', async () => {
    (cache.get as jest.Mock).mockResolvedValue(null);
    const value = { items: ['fresh'] };
    const next = { handle: jest.fn().mockReturnValue(of(value)) };

    const result = await interceptor.intercept(context, next as CallHandler);

    await expect(firstValueFrom(result)).resolves.toEqual(value);
    expect(next.handle).toHaveBeenCalledTimes(1);
    expect(cache.set).toHaveBeenCalledWith(key, value, 30);
    expect(response.setHeader).toHaveBeenCalledWith('X-Cache-Status', 'MISS');
  });
});

// ── Issue #42 — user-scoped cache keys ─────────────────────────────────────

describe('HttpCacheInterceptor — user-scoped keys (Issue #42)', () => {
  let cacheGet: jest.Mock;
  let cacheSet: jest.Mock;
  let cacheService: CacheService;

  beforeEach(() => {
    cacheGet = jest.fn().mockResolvedValue(null);
    cacheSet = jest.fn().mockResolvedValue(undefined);
    cacheService = {
      buildKey: (ns: string, params: Record<string, unknown>) => {
        const parts = Object.keys(params)
          .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
          .sort()
          .map((k) => `${k}=${params[k]}`);
        return `cache:${ns}${parts.length ? ':' + parts.join('&') : ''}`;
      },
      get: cacheGet,
      set: cacheSet,
      invalidateNamespace: jest.fn().mockResolvedValue(undefined),
    } as unknown as CacheService;
  });

  it('produces distinct cache keys for two requests with different user ids', async () => {
    const metadata = {
      [CACHE_NAMESPACE_KEY]: 'courses',
      [CACHE_TTL_KEY]: undefined,
      [CACHE_PUBLIC_KEY]: false,
    };

    const reflector = makeReflector(metadata);
    const interceptor = new HttpCacheInterceptor(cacheService, reflector);

    // User A
    const [ctxA, headersA] = makeContext({ user: { id: 'user-a' }, metadata });
    (ctxA as any).__metadata = metadata;
    const reflectorA = makeReflector({ ...metadata });
    const interceptorA = new HttpCacheInterceptor(cacheService, reflectorA);
    const obsA = await interceptorA.intercept(ctxA, makeHandler('data-a'));
    await lastValueFrom(obsA);
    const keyA = cacheSet.mock.calls[0]?.[0] as string;

    // User B
    const [ctxB] = makeContext({ user: { id: 'user-b' }, metadata });
    cacheGet.mockResolvedValue(null);
    const obsB = await interceptor.intercept(ctxB, makeHandler('data-b'));
    await lastValueFrom(obsB);
    const keyB = cacheSet.mock.calls[1]?.[0] as string;

    expect(keyA).toBeDefined();
    expect(keyB).toBeDefined();
    expect(keyA).not.toBe(keyB);
    expect(headersA['X-Cache-Status']).toBe('MISS');
  });

  it('produces the same key for two users when the endpoint is marked public', async () => {
    const metadata = {
      [CACHE_NAMESPACE_KEY]: 'courses',
      [CACHE_TTL_KEY]: undefined,
      [CACHE_PUBLIC_KEY]: true,
    };
    const reflector = makeReflector(metadata);
    const interceptor = new HttpCacheInterceptor(cacheService, reflector);

    const [ctxA, headersA] = makeContext({ user: { id: 'user-a' }, metadata });
    const obsA = await interceptor.intercept(ctxA, makeHandler('shared'));
    await lastValueFrom(obsA);
    const keyA = cacheSet.mock.calls[0]?.[0] as string;

    cacheGet.mockResolvedValue(null);
    const [ctxB] = makeContext({ user: { id: 'user-b' }, metadata });
    const obsB = await interceptor.intercept(ctxB, makeHandler('shared'));
    await lastValueFrom(obsB);
    const keyB = cacheSet.mock.calls[1]?.[0] as string;

    expect(keyA).toBe(keyB);
  });

  it('sets X-Cache-Status to MISS on first request and HIT on second (same user)', async () => {
    const metadata = {
      [CACHE_NAMESPACE_KEY]: 'courses',
      [CACHE_TTL_KEY]: 60,
      [CACHE_PUBLIC_KEY]: false,
    };
    const reflector = makeReflector(metadata);
    const interceptor = new HttpCacheInterceptor(cacheService, reflector);

    const [ctx1, h1] = makeContext({ user: { id: 'user-x' }, metadata });
    const obs1 = await interceptor.intercept(ctx1, makeHandler('result'));
    await lastValueFrom(obs1);
    expect(h1['X-Cache-Status']).toBe('MISS');

    // Now simulate a cache hit on second request
    const storedKey = cacheSet.mock.calls[0][0] as string;
    cacheGet.mockImplementation(async (k) => (k === storedKey ? 'result' : null));

    const [ctx2, h2] = makeContext({ user: { id: 'user-x' }, metadata });
    const obs2 = await interceptor.intercept(ctx2, makeHandler('result'));
    await lastValueFrom(obs2);
    expect(h2['X-Cache-Status']).toBe('HIT');
  });
});

// ── Issue #41 — no unhandled rejection on cache.set failure ────────────────

describe('HttpCacheInterceptor — cache write error handling (Issue #41)', () => {
  it('does not propagate an unhandled rejection when cache.set rejects', async () => {
    const failingSet = jest.fn().mockRejectedValue(new Error('Redis down'));
    const cacheService = {
      buildKey: (ns: string) => `cache:${ns}`,
      get: jest.fn().mockResolvedValue(null),
      set: failingSet,
      invalidateNamespace: jest.fn(),
    } as unknown as CacheService;

    const metadata = { [CACHE_NAMESPACE_KEY]: 'courses' };
    const reflector = makeReflector(metadata);
    const interceptor = new HttpCacheInterceptor(cacheService, reflector);
    const [ctx] = makeContext({ metadata });

    // Should resolve without throwing
    const obs = await interceptor.intercept(ctx, makeHandler('data'));
    await expect(lastValueFrom(obs)).resolves.toBe('data');
    expect(failingSet).toHaveBeenCalled();
  });

  it('calls invalidateNamespace when a non-GET handler is decorated with @InvalidatesCache', async () => {
    const invalidate = jest.fn().mockResolvedValue(undefined);
    const cacheService = {
      buildKey: jest.fn(),
      get: jest.fn(),
      set: jest.fn(),
      invalidateNamespace: invalidate,
    } as unknown as CacheService;

    const metadata = { [CACHE_INVALIDATE_KEY]: ['courses'] };
    const reflector = makeReflector(metadata);
    const interceptor = new HttpCacheInterceptor(cacheService, reflector);
    const [ctx] = makeContext({ method: 'POST', metadata });

    const obs = await interceptor.intercept(ctx, makeHandler({ id: '1' }));
    await lastValueFrom(obs);

    expect(invalidate).toHaveBeenCalledWith('courses');
  });
});


// ── Issue #200 — tenant-scoped cache keys ──────────────────────────────────

describe('HttpCacheInterceptor — tenant-scoped keys (Issue #200)', () => {
  it('produces distinct cache keys for different tenants even on public endpoints', async () => {
    const { tenantContext } = await import('../tenant/tenant-context');
    const cacheSet = jest.fn().mockResolvedValue(undefined);
    const cacheService = {
      buildKey: (ns: string, params: Record<string, unknown>) => {
        const parts = Object.keys(params)
          .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
          .sort()
          .map((k) => `${k}=${params[k]}`);
        return `cache:${ns}${parts.length ? ':' + parts.join('&') : ''}`;
      },
      get: jest.fn().mockResolvedValue(null),
      set: cacheSet,
      invalidateNamespace: jest.fn().mockResolvedValue(undefined),
    } as unknown as CacheService;
    const metadata = {
      [CACHE_NAMESPACE_KEY]: 'courses:list',
      [CACHE_TTL_KEY]: 60,
      [CACHE_PUBLIC_KEY]: true,
    };
    const interceptor = new HttpCacheInterceptor(cacheService, makeReflector(metadata));

    const [ctxA] = makeContext({ metadata });
    await tenantContext.run({ tenantId: 'tenant-a', tenantSlug: 'a' }, async () => {
      const obs = await interceptor.intercept(ctxA, makeHandler('a'));
      await lastValueFrom(obs);
    });
    const [ctxB] = makeContext({ metadata });
    await tenantContext.run({ tenantId: 'tenant-b', tenantSlug: 'b' }, async () => {
      const obs = await interceptor.intercept(ctxB, makeHandler('b'));
      await lastValueFrom(obs);
    });

    const keyA = cacheSet.mock.calls[0][0] as string;
    const keyB = cacheSet.mock.calls[1][0] as string;
    expect(keyA).toContain('_tid=tenant-a');
    expect(keyB).toContain('_tid=tenant-b');
    expect(keyA).not.toBe(keyB);
  });
});
