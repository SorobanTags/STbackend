// prisma.service.ts
import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * Prisma's PostgreSQL connection pool is configured through the datasource URL.
 * Environment defaults can be overridden by explicit URL parameters.
 */
export function configuredDatabaseUrl(raw = process.env.DATABASE_URL): string | undefined {
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid DATABASE_URL: ${reason}`);
  }
  if (!url.searchParams.has('connection_limit')) {
    const limit = Number(process.env.PRISMA_CONNECTION_LIMIT ?? '10');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
      throw new Error('Invalid PRISMA_CONNECTION_LIMIT: must be an integer between 1 and 1000');
    }
    url.searchParams.set('connection_limit', String(limit));
  }
  if (!url.searchParams.has('pool_timeout')) {
    const timeout = Number(process.env.PRISMA_POOL_TIMEOUT_SECONDS ?? '10');
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 300) {
      throw new Error('Invalid PRISMA_POOL_TIMEOUT_SECONDS: must be an integer between 1 and 300');
    }
    url.searchParams.set('pool_timeout', String(timeout));
  }
  return url.toString();
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    const url = configuredDatabaseUrl();
    super(
      url
        ? {
            datasources: { db: { url } },
            log: [{ emit: 'event', level: 'query' }],
          }
        : { log: [{ emit: 'event', level: 'query' }] },
    );

    const thresholdMs = Number(process.env.PRISMA_SLOW_QUERY_THRESHOLD_MS ?? '200');
    const effectiveThreshold =
      Number.isFinite(thresholdMs) && thresholdMs > 0 ? thresholdMs : 200;

    (this as unknown as { $on: (event: string, cb: (e: { duration: number; query: string }) => void) => void }).$on(
      'query',
      (event) => {
        if (event.duration >= effectiveThreshold) {
          this.logger.warn(
            `Slow Prisma query (${event.duration}ms >= ${effectiveThreshold}ms): ${event.query.slice(0, 200)}`,
          );
        }
      },
    );
  }

  async onModuleInit() {
    await this.$connect();
    this.logger.log('Database connected');
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
