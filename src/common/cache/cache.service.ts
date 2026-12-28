// cache.service.ts — issue #92: Redis-backed API response caching
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { REDIS_CLIENT } from './cache.constants';

const DEFAULT_TTL_SECONDS = 60;
const DEFAULT_INVALIDATE_MAX_KEYS = 10_000;
const SCAN_BATCH_SIZE = 100;

export interface CacheStats {
  hits: number;
  misses: number;
  hitRate: number;
  /** Counters are process-local and reset on restart. */
  scope: 'instance';
}

export interface InvalidateNamespaceOptions {
  maxKeys?: number;
}

@Injectable()
export class CacheService implements OnModuleDestroy {
  private readonly logger = new Logger(CacheService.name);
  private readonly redis: Redis;
  private readonly defaultTtlSeconds: number;

  private hits = 0;
  private misses = 0;
  private readonly redis: Redis;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly configService: ConfigService,
  ) {
    const redisUrl = this.configService.get<string>('REDIS_URL');
    this.redis = redisUrl
      ? new Redis(redisUrl, { lazyConnect: true })
      : new Redis({
          host: this.configService.get<string>('REDIS_HOST', 'localhost'),
          port: this.configService.get<number>('REDIS_PORT', 6379),
          password: this.configService.get<string>('REDIS_PASSWORD') || undefined,
          lazyConnect: true,
        });
  }

  async ping(): Promise<number> {
    const startedAt = Date.now();
    await this.redis.ping();
    return Date.now() - startedAt;
  }

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit();
  }

  /**
   * Retrieves a value from the cache by key.
   * Returns null if the key doesn't exist.
   * Tracks hit/miss statistics for cache metrics.
   */
  async get<T>(key: string): Promise<T | null> {
    try {
      const raw = await this.redis.get(key);
      if (raw === null) {
        this.misses += 1;
        return null;
      }
      this.hits += 1;
      return JSON.parse(raw) as T;
    } catch (err) {
      this.logger.warn(`Cache read failed for "${key}": ${(err as Error).message}`);
      this.misses += 1;
      return null;
    }
  }

  /**
   * Stores a value in the cache with an optional TTL.
   * TTL should be provided in seconds.
   */
  async set(key: string, value: unknown, ttlSeconds: number = this.defaultTtlSeconds): Promise<void> {
    try {
      const serialized = JSON.stringify(value);
      if (ttlSeconds && ttlSeconds > 0) {
        await this.redis.setex(key, ttlSeconds, serialized);
      } else {
        await this.redis.set(key, serialized);
      }
    } catch (err) {
      this.logger.warn(`Cache write failed for "${key}": ${(err as Error).message}`);
    }
  }

  async del(key: string): Promise<void> {
    try {
      await this.redis.del(key);
    } catch (err) {
      this.logger.warn(`Cache delete failed for "${key}": ${(err as Error).message}`);
    }
  }

  /** Remaining lifetime of a key in seconds; negative when missing or without expiry. */
  async ttl(key: string): Promise<number> {
    try {
      return await this.redis.ttl(key);
    } catch (err) {
      this.logger.warn(`Cache TTL read failed for "${key}": ${(err as Error).message}`);
      return -1;
    }
  }

  /**
   * Builds a cache key from a namespace and optional params.
   * Used by HttpCacheInterceptor to generate unique keys based on route params,
   * query params, and user identity.
   * 
   * Example: buildKey('courses:list', { page: 1, _uid: 'user-123' })
   *   => 'courses:list:page=1:_uid=user-123'
   */
  buildKey(namespace: string, params?: Record<string, any>): string {
    if (!params || Object.keys(params).length === 0) {
      return namespace;
    }
    // Sort keys for deterministic key generation
    const sortedKeys = Object.keys(params).sort();
    const parts = sortedKeys.map((k) => `${k}=${encodeURIComponent(String(params[k]))}`);
    return `${namespace}:${parts.join(':')}`;
  }

  /**
   * Atomically increments a counter and applies a TTL on first creation.
   * Used by rate limiters (e.g. OTP throttling) so the window is shared
   * across instances and expires automatically instead of leaking memory.
   * Returns the post-increment count and the remaining TTL in seconds.
   */
  async increment(key: string, ttlSeconds: number): Promise<{ count: number; ttlSeconds: number }> {
    try {
      const results = await this.redis.multi().incr(key).ttl(key).exec();
      const count = Number(results?.[0]?.[1] ?? 0);
      let ttl = Number(results?.[1]?.[1] ?? -1);
      if (ttl < 0) {
        await this.redis.expire(key, ttlSeconds);
        ttl = ttlSeconds;
      }
      return { count, ttlSeconds: ttl };
    } catch (err) {
      this.logger.warn(`Cache increment failed for "${key}": ${(err as Error).message}`);
      return { count: 0, ttlSeconds };
    }
  }

  /**
   * Deletes a key from the cache.
   */
  async del(key: string): Promise<void> {
    try {
      await this.redis.del(key);
    } catch (error) {
      this.logger.warn(`Cache delete failed for key ${key}: ${(error as Error).message}`);
    }
  }

  private resolveMaxKeys(options?: InvalidateNamespaceOptions): number {
    if (options?.maxKeys !== undefined) {
      return options.maxKeys;
    }
    const configured = this.configService?.get<string | number>(
      'CACHE_INVALIDATE_MAX_KEYS',
    );
    const parsed = Number(configured);
    return Number.isFinite(parsed) && parsed > 0
      ? parsed
      : DEFAULT_INVALIDATE_MAX_KEYS;
  }

  /**
   * Invalidates every cached entry under a namespace and returns the number of
   * keys deleted. Failures are logged, not thrown: the database write has
   * already committed, and entries still expire through their TTL.
   */
  getStats(): CacheStats {
    const total = this.hits + this.misses;
    return {
      hits: this.hits,
      misses: this.misses,
      hitRate: total === 0 ? 0 : this.hits / total,
      scope: 'instance',
    };
  }

  /**
   * Invalidates every cached entry under a namespace and returns the number of
   * keys deleted. Failures are logged, not thrown: the database write has
   * already committed, and entries still expire through their TTL.
   */
  async invalidateNamespace(
    namespace: string,
    options: InvalidateNamespaceOptions = {},
  ): Promise<number> {
    const maxKeys = options.maxKeys ?? this.configuredMaxKeys();
    const pattern = `cache:${namespace}*`;
    let deleted = 0;
    let cursor = '0';

    try {
      do {
        const [nextCursor, keys] = await this.redis.scan(
          cursor,
          'MATCH',
          pattern,
          'COUNT',
          SCAN_BATCH_SIZE,
        );
        cursor = nextCursor;

        const batch = keys.slice(0, maxKeys - deleted);
        if (batch.length > 0) {
          await this.redis.del(...batch);
          deleted += batch.length;
        }
        }

        if (deleted >= maxKeys && (cursor !== '0' || batch.length < keys.length)) {
          this.logger.warn(
            `Invalidation of "${namespace}" stopped at the ${maxKeys}-key cap; stale entries may remain`,
          );
          break;
        }
      } while (cursor !== '0');
    } catch (err) {
      this.logger.warn(
        `Cache invalidation failed for namespace "${namespace}" after ${deleted} keys: ${(err as Error).message}`,
      );
    }
    return deleted;
  }
  private configuredMaxKeys(): number {
    const parsed = Number(this.config.get('CACHE_INVALIDATE_MAX_KEYS'));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_INVALIDATE_MAX_KEYS;
  }

  getStats(): CacheStats {
    const total = this.hits + this.misses;
    return {
      hits: this.hits,
      misses: this.misses,
      hitRate: total > 0 ? this.hits / total : 0,
      scope: 'instance',
    };
  }

  resetStats(): void {
    this.hits = 0;
    this.misses = 0;
  }
}
