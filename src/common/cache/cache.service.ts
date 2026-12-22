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
  scope: 'instance' | 'cluster';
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

    this.defaultTtlSeconds = this.config.get<number>(
      'CACHE_TTL_SECONDS',
      DEFAULT_TTL_SECONDS,
    );
  }

  async onModuleDestroy() {
    await this.redis.quit().catch(() => undefined);
  }

  buildKey(namespace: string, params: Record<string, unknown> = {}): string {
    const sortedEntries = Object.keys(params)
      .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
      .sort()
      .map((k) => `${k}=${String(params[k])}`);
    return `cache:${namespace}${sortedEntries.length ? ':' + sortedEntries.join('&') : ''}`;
  }

  async ping(): Promise<number> {
    const startedAt = Date.now();
    await this.redis.ping();
    return Date.now() - startedAt;
  }

  async ttl(key: string): Promise<number> {
    try {
      return await this.redis.ttl(key);
    } catch (err) {
      this.logger.warn(`Cache TTL lookup failed for "${key}": ${(err as Error).message}`);
      return -1;
    }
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

  async increment(key: string, ttlSeconds: number): Promise<number> {
    const count = await this.redis.incr(key);
    if (count === 1) {
      await this.redis.expire(key, ttlSeconds);
    }
    return count;
  }

  async set(
    key: string,
    value: unknown,
    ttlSeconds: number = this.defaultTtlSeconds,
  ): Promise<void> {
    try {
      await this.redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (err) {
      this.logger.warn(`Cache write failed for "${key}": ${(err as Error).message}`);
    }
  }

  async del(key: string): Promise<void> {
    await this.redis.del(key).catch(() => undefined);
  }

  getStats(): CacheStats {
    const total = this.hits + this.misses;
    return {
      hits: this.hits,
      misses: this.misses,
      hitRate: total === 0 ? 0 : this.hits / total,
      scope: 'instance',
    };
  }

  resetStats(): void {
    this.hits = 0;
    this.misses = 0;
  }

  async invalidateNamespace(
    namespace: string,
    options?: InvalidateNamespaceOptions,
  ): Promise<number> {
    const maxKeys = this.resolveMaxKeys(options);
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

        if (keys.length > 0) {
          await this.redis.del(...keys);
          deleted += keys.length;
        }

        if (deleted >= maxKeys) {
          this.logger.warn(
            `invalidateNamespace(${namespace}) reached maxKeys cap (${maxKeys}); deleted ${deleted} keys, namespace may be partially invalidated`,
          );
          break;
        }
      } while (cursor !== '0');
    } catch (error) {
      this.logger.warn(
        `invalidateNamespace(${namespace}) failed after deleting ${deleted} keys: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw error;
    }

    return deleted;
  }

  private resolveMaxKeys(options?: InvalidateNamespaceOptions): number {
    if (options?.maxKeys !== undefined) {
      return options.maxKeys;
    }
    const configured = this.config?.get<string | number>(
      'CACHE_INVALIDATE_MAX_KEYS',
    );
    const parsed = Number(configured);
    return Number.isFinite(parsed) && parsed > 0
      ? parsed
      : DEFAULT_INVALIDATE_MAX_KEYS;
  }
}
