import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { configuredDatabaseUrl, PrismaService } from '../prisma.service';
import { ShardRouterService } from './shard-router.service';
import { ShardConfig, ShardHealthStatus, ShardStrategy } from './shard.types';

/**
 * Parses sharding configuration from environment variables:
 * - DB_SHARDING_ENABLED=true|false (default: false)
 * - DB_SHARD_STRATEGY=hash|range|tenant (default: hash)
 * - DB_SHARD_VIRTUAL_NODES=128
 * - DB_SHARD_URLS="shard-0=postgres://...,shard-1=postgres://..."
 */
export function parseShardConfigsFromEnv(
  raw = process.env.DB_SHARD_URLS,
): ShardConfig[] {
  if (!raw || !raw.trim()) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry, idx) => {
      const eqIdx = entry.indexOf('=');
      if (eqIdx > 0 && !entry.startsWith('postgres')) {
        return {
          id: entry.slice(0, eqIdx).trim(),
          url: entry.slice(eqIdx + 1).trim(),
        };
      }
      return {
        id: `shard-${idx}`,
        url: entry,
      };
    });
}

@Injectable()
export class ShardManagerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ShardManagerService.name);
  private readonly clients = new Map<string, PrismaClient>();
  private enabled = false;

  constructor(
    private readonly defaultPrisma: PrismaService,
    private readonly router: ShardRouterService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.enabled = process.env.DB_SHARDING_ENABLED === 'true';
    if (!this.enabled) {
      this.logger.log('Database sharding disabled; routing all queries to primary PrismaService');
      return;
    }

    const strategy = (process.env.DB_SHARD_STRATEGY as ShardStrategy) || 'hash';
    const virtualNodes = Number(process.env.DB_SHARD_VIRTUAL_NODES ?? '128');
    const shards = parseShardConfigsFromEnv();

    if (shards.length === 0) {
      this.logger.warn('DB_SHARDING_ENABLED=true but DB_SHARD_URLS is empty; falling back to primary');
      this.enabled = false;
      return;
    }

    this.router.configure(shards, strategy, virtualNodes);
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Returns the PrismaClient responsible for the given shard key.
   * When sharding is disabled, returns the primary PrismaService.
   */
  getClientForKey(shardKey: string): PrismaClient {
    if (!this.enabled) {
      return this.defaultPrisma;
    }
    const { shardId } = this.router.resolve(shardKey);
    return this.getClientByShardId(shardId);
  }

  getClientByShardId(shardId: string): PrismaClient {
    if (!this.enabled) {
      return this.defaultPrisma;
    }
    const existing = this.clients.get(shardId);
    if (existing) return existing;

    const config = this.router.getShardConfig(shardId);
    if (!config) {
      throw new Error(`Unknown database shard: ${shardId}`);
    }

    const url = configuredDatabaseUrl(config.url);
    const client = new PrismaClient(url ? { datasources: { db: { url } } } : {});
    this.clients.set(shardId, client);
    return client;
  }

  /**
   * Executes a callback against the shard owning `shardKey`.
   */
  async executeOnShard<T>(
    shardKey: string,
    fn: (client: PrismaClient, shardId: string) => Promise<T>,
  ): Promise<T> {
    if (!this.enabled) {
      return fn(this.defaultPrisma, 'primary');
    }
    const { shardId } = this.router.resolve(shardKey);
    const client = this.getClientByShardId(shardId);
    return fn(client, shardId);
  }

  /**
   * Executes a scatter-gather query across all configured shards in parallel.
   */
  async executeScatterGather<T>(
    fn: (client: PrismaClient, shardId: string) => Promise<T>,
  ): Promise<Array<{ shardId: string; result: T }>> {
    if (!this.enabled) {
      const result = await fn(this.defaultPrisma, 'primary');
      return [{ shardId: 'primary', result }];
    }

    const shardIds = this.router.getShardIds();
    return Promise.all(
      shardIds.map(async (shardId) => {
        const client = this.getClientByShardId(shardId);
        const result = await fn(client, shardId);
        return { shardId, result };
      }),
    );
  }

  /**
   * Checks connectivity and latency for every configured shard.
   */
  async checkHealth(): Promise<ShardHealthStatus[]> {
    if (!this.enabled) {
      const start = Date.now();
      try {
        await this.defaultPrisma.$queryRaw`SELECT 1`;
        return [{ shardId: 'primary', healthy: true, latencyMs: Date.now() - start }];
      } catch (err) {
        return [
          {
            shardId: 'primary',
            healthy: false,
            latencyMs: Date.now() - start,
            error: err instanceof Error ? err.message : String(err),
          },
        ];
      }
    }

    return Promise.all(
      this.router.getShardIds().map(async (shardId) => {
        const start = Date.now();
        try {
          const client = this.getClientByShardId(shardId);
          await client.$queryRaw`SELECT 1`;
          return { shardId, healthy: true, latencyMs: Date.now() - start };
        } catch (err) {
          return {
            shardId,
            healthy: false,
            latencyMs: Date.now() - start,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }),
    );
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all(
      Array.from(this.clients.values()).map((client) => client.$disconnect()),
    );
    this.clients.clear();
  }
}
