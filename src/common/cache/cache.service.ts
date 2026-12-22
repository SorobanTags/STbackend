// cache.service.ts — issue #92: Redis-backed API response caching
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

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

  constructor(private readonly config: ConfigService) {
    const redisUrl = this.config.get<string>('REDIS_URL');
    this.redis = redisUrl
      ? new Redis(redisUrl, { lazyConnect: false, maxRetriesPerRequest: 2 })
      : new Redis({
          host: this.config.get<string>('REDIS_HOST', 'localhost'),
          port: this.config.get<number>('REDIS_PORT', 6379),
          password: this.config.get<string>('REDIS_PASSWORD') || undefined,
          maxRetriesPerRequest: 2,
        });

    this.redis.on('error', (err) => {
      this.logger.warn(`Redis connection error: ${err.message}`);
    });

    this.defaultTtlSeconds = this.config.get<number>('CACHE_TTL_SECONDS', DEFAULT_TTL_SECONDS);
  }

  async onModuleDestroy() {
    await this.redis.quit().catch(() => undefined);
  }

  /**
   * Deterministic cache key from a namespace and a set of query params.
   * Params are sorted so equivalent queries in a different order share a key.
   */
  buildKey(namespace: string, params: Record<string, unknown> = {}): string {
    const sortedEntries = Object.keys(params)
      .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
      .sort()
      .map((k) => `${k}=${String(params[k])}`);
    return `cache:${namespace}${sortedEntries.length ? ':' + sortedEntries.join('&') : ''}`;
  }

  /**
   * Round-trip Redis PING used by the aggregate /health check (issue #170).
   * Rejects when the connection is down so the health aggregation fails the
   * readiness probe. Returns the round-trip time in milliseconds.
   */
  async ping(): Promise<number> {
    const startedAt = Date.now();
    await this.redis.ping();
    return Date.now() - startedAt;
  }

  async get<T = unknown>(key: string): Promise<T | null> {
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

  async set(key: string, value: unknown, ttlSeconds: number = this.defaultTtlSeconds): Promise<void> {
    try {
      await this.redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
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

  /** Increments a shared counter, applying a TTL when the counter is first created. */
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
          cursor, 'MATCH', pattern, 'COUNT', SCAN_BATCH_SIZE,
        );
        cursor = nextCursor;

        const batch = keys.slice(0, maxKeys - deleted);
        if (batch.length) {
          await this.redis.del(...batch);
          deleted += batch.length;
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
