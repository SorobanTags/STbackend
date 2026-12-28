import { Injectable, Logger } from '@nestjs/common';

export interface SlowQueryRecord {
  model: string;
  action: string;
  durationMs: number;
  timestamp: string;
  queryPreview?: string;
}

export interface SlowQuerySummary {
  thresholdMs: number;
  totalQueries: number;
  slowQueries: number;
  maxDurationMs: number;
  avgDurationMs: number;
  recentSlowQueries: SlowQueryRecord[];
}

export interface CursorPaginationInput {
  cursor?: string;
  limit?: number;
  maxLimit?: number;
}

export interface CursorPaginationArgs {
  take: number;
  skip?: number;
  cursor?: { id: string };
}

@Injectable()
export class QueryOptimizerService {
  private readonly logger = new Logger(QueryOptimizerService.name);
  private readonly maxRecent = 100;
  private thresholdMs: number;
  private totalQueries = 0;
  private totalDurationMs = 0;
  private maxDurationMs = 0;
  private slowCount = 0;
  private recentSlow: SlowQueryRecord[] = [];

  constructor() {
    const envThreshold = Number(process.env.PRISMA_SLOW_QUERY_THRESHOLD_MS ?? '200');
    this.thresholdMs =
      Number.isFinite(envThreshold) && envThreshold > 0 ? envThreshold : 200;
  }

  getThresholdMs(): number {
    return this.thresholdMs;
  }

  setThresholdMs(ms: number): void {
    if (!Number.isFinite(ms) || ms <= 0) {
      throw new Error('Slow query threshold must be a positive number');
    }
    this.thresholdMs = ms;
  }

  recordQuery(
    model: string,
    action: string,
    durationMs: number,
    queryPreview?: string,
  ): void {
    this.totalQueries += 1;
    this.totalDurationMs += durationMs;
    if (durationMs > this.maxDurationMs) {
      this.maxDurationMs = durationMs;
    }

    if (durationMs >= this.thresholdMs) {
      this.slowCount += 1;
      const record: SlowQueryRecord = {
        model,
        action,
        durationMs,
        timestamp: new Date().toISOString(),
        queryPreview: queryPreview ? queryPreview.slice(0, 200) : undefined,
      };
      this.recentSlow.push(record);
      if (this.recentSlow.length > this.maxRecent) {
        this.recentSlow.shift();
      }
      this.logger.warn(
        `Slow query detected (${durationMs}ms >= ${this.thresholdMs}ms): ${model}.${action}`,
      );
    }
  }

  getSlowQuerySummary(): SlowQuerySummary {
    return {
      thresholdMs: this.thresholdMs,
      totalQueries: this.totalQueries,
      slowQueries: this.slowCount,
      maxDurationMs: this.maxDurationMs,
      avgDurationMs:
        this.totalQueries > 0
          ? Math.round((this.totalDurationMs / this.totalQueries) * 100) / 100
          : 0,
      recentSlowQueries: [...this.recentSlow],
    };
  }

  resetMetrics(): void {
    this.totalQueries = 0;
    this.totalDurationMs = 0;
    this.maxDurationMs = 0;
    this.slowCount = 0;
    this.recentSlow = [];
  }

  /**
   * Builds Prisma cursor-based pagination arguments to avoid expensive OFFSET scans
   * on large tables (e.g., enrollments, chain_events, notifications).
   */
  buildCursorPagination(input: CursorPaginationInput = {}): CursorPaginationArgs {
    const maxLimit = input.maxLimit ?? 100;
    const rawLimit = input.limit ?? 20;
    const take = Math.min(Math.max(1, Math.floor(rawLimit)), maxLimit);

    if (input.cursor) {
      return {
        take,
        skip: 1,
        cursor: { id: input.cursor },
      };
    }

    return { take };
  }

  /**
   * Batches ID lookups in chunks to prevent N+1 queries and oversized SQL IN clauses.
   */
  async batchLoadByIds<T>(
    ids: string[],
    loader: (chunk: string[]) => Promise<T[]>,
    chunkSize = 100,
  ): Promise<T[]> {
    const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
    if (uniqueIds.length === 0) return [];

    const size = Math.max(1, chunkSize);
    const results: T[] = [];
    for (let i = 0; i < uniqueIds.length; i += size) {
      const chunk = uniqueIds.slice(i, i + size);
      const rows = await loader(chunk);
      results.push(...rows);
    }
    return results;
  }
}
