export type ShardStrategy = 'hash' | 'range' | 'tenant';

export interface ShardRange {
  /** Inclusive lower bound (lexicographical or numeric string) */
  min: string;
  /** Exclusive upper bound */
  max: string;
}

export interface ShardConfig {
  id: string;
  url: string;
  weight?: number;
  readOnly?: boolean;
  range?: ShardRange;
  tenants?: string[];
}

export interface ShardRoutingResult {
  shardId: string;
  strategy: ShardStrategy;
  key: string;
  readOnly: boolean;
}

export interface ShardHealthStatus {
  shardId: string;
  healthy: boolean;
  latencyMs: number;
  error?: string;
}

export interface ShardingOptions {
  enabled: boolean;
  strategy: ShardStrategy;
  virtualNodes: number;
  shards: ShardConfig[];
}
