import { Injectable, Logger } from '@nestjs/common';
import { ShardConfig, ShardRoutingResult, ShardStrategy } from './shard.types';

interface HashRingNode {
  hash: number;
  shardId: string;
}

/**
 * Deterministic 32-bit FNV-1a hash used for consistent-hash ring placement.
 */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

@Injectable()
export class ShardRouterService {
  private readonly logger = new Logger(ShardRouterService.name);
  private strategy: ShardStrategy = 'hash';
  private virtualNodes = 128;
  private shards = new Map<string, ShardConfig>();
  private ring: HashRingNode[] = [];
  private tenantMap = new Map<string, string>();

  configure(
    shards: ShardConfig[],
    strategy: ShardStrategy = 'hash',
    virtualNodes = 128,
  ): void {
    this.strategy = strategy;
    this.virtualNodes = Math.max(1, virtualNodes);
    this.shards.clear();
    this.tenantMap.clear();
    this.ring = [];

    for (const shard of shards) {
      this.shards.set(shard.id, shard);
      if (shard.tenants) {
        for (const tenant of shard.tenants) {
          this.tenantMap.set(tenant, shard.id);
        }
      }
      const weight = Math.max(1, shard.weight ?? 1);
      const vnodes = this.virtualNodes * weight;
      for (let i = 0; i < vnodes; i++) {
        this.ring.push({
          hash: fnv1a32(`${shard.id}#${i}`),
          shardId: shard.id,
        });
      }
    }

    this.ring.sort((a, b) => a.hash - b.hash);
    this.logger.log(
      `Configured ${this.shards.size} shards using "${this.strategy}" strategy (${this.ring.length} ring nodes)`,
    );
  }

  getStrategy(): ShardStrategy {
    return this.strategy;
  }

  getShardIds(): string[] {
    return Array.from(this.shards.keys());
  }

  getShardConfig(shardId: string): ShardConfig | undefined {
    return this.shards.get(shardId);
  }

  resolve(key: string): ShardRoutingResult {
    if (this.shards.size === 0) {
      throw new Error('No database shards configured');
    }
    if (!key || !key.trim()) {
      throw new Error('Shard routing key must be a non-empty string');
    }

    let shardId: string;
    switch (this.strategy) {
      case 'tenant':
        shardId = this.resolveByTenant(key);
        break;
      case 'range':
        shardId = this.resolveByRange(key);
        break;
      case 'hash':
      default:
        shardId = this.resolveByHash(key);
        break;
    }

    const config = this.shards.get(shardId)!;
    return {
      shardId,
      strategy: this.strategy,
      key,
      readOnly: Boolean(config.readOnly),
    };
  }

  private resolveByTenant(tenantId: string): string {
    const pinned = this.tenantMap.get(tenantId);
    if (pinned && this.shards.has(pinned)) {
      return pinned;
    }
    // Fallback to consistent hashing for unpinned tenants
    return this.resolveByHash(tenantId);
  }

  private resolveByRange(key: string): string {
    for (const shard of this.shards.values()) {
      if (shard.range && key >= shard.range.min && key < shard.range.max) {
        return shard.id;
      }
    }
    // Fallback to consistent hashing if key falls outside explicit ranges
    return this.resolveByHash(key);
  }

  private resolveByHash(key: string): string {
    const target = fnv1a32(key);
    let low = 0;
    let high = this.ring.length - 1;

    while (low <= high) {
      const mid = (low + high) >>> 1;
      if (this.ring[mid].hash === target) {
        return this.ring[mid].shardId;
      }
      if (this.ring[mid].hash < target) {
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    // Wrap around the ring
    const index = low < this.ring.length ? low : 0;
    return this.ring[index].shardId;
  }
}
