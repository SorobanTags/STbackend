// partition-maintenance.service.ts — issue #246
//
// Keeps monthly partitions created ahead of time for every table in
// PARTITIONED_TABLES, and (optionally) drops months past retention.
//  - PARTITION_MONTHS_AHEAD (default 3): future months to keep ready.
//  - ANALYTICS_EVENTS_RETENTION_MONTHS (unset = keep forever): months of
//    analytics events to keep. Older partitions are detached, then dropped,
//    which is instant compared with DELETE on a large table.
// Rows outside every monthly partition land in <table>_default; a non-empty
// default partition is reported as a warning because it blocks creating the
// partition for that month.
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from './prisma.service';

export interface PartitionedTable {
  table: string;
  /** Env var holding the retention in months; unset/0 = keep forever. */
  retentionEnv?: string;
}

export const PARTITIONED_TABLES: PartitionedTable[] = [
  { table: 'analytics_events', retentionEnv: 'ANALYTICS_EVENTS_RETENTION_MONTHS' },
];

export interface PartitionInfo {
  name: string;
  bounds: string;
  month: string | null;
  estimatedRows: number;
  totalBytes: number;
}

export interface MaintenanceResult {
  table: string;
  ensured: string[];
  dropped: string[];
  defaultRows: number;
  errors: string[];
}

const PART_RE = /_y(\d{4})m(\d{2})$/;

/** "analytics_events_y2026m10" → "2026-10-01" */
export function partitionMonth(name: string): string | null {
  const m = PART_RE.exec(name);
  return m ? `${m[1]}-${m[2]}-01` : null;
}

/** First day of each month from `from`'s month through `monthsAhead` months later. */
export function monthsToEnsure(from: Date, monthsAhead: number): string[] {
  const out: string[] = [];
  for (let i = 0; i <= monthsAhead; i++) {
    const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + i, 1));
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

/** Partitions whose whole month ended before the retention cutoff. */
export function partitionsPastRetention(names: string[], now: Date, retentionMonths: number): string[] {
  if (!retentionMonths || retentionMonths <= 0) return [];
  const cutoff = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - retentionMonths, 1);
  return names.filter((n) => {
    const month = partitionMonth(n);
    if (!month) return false;
    const [y, m] = month.split('-').map(Number);
    return Date.UTC(y, m, 1) <= cutoff; // the month after it starts on/before the cutoff
  });
}

@Injectable()
export class PartitionMaintenanceService implements OnApplicationBootstrap {
  private readonly logger = new Logger(PartitionMaintenanceService.name);
  private running = false;

  constructor(private readonly prisma: PrismaService) {}

  async onApplicationBootstrap() {
    // Make sure this month's partition exists right after deploy, without
    // blocking startup if the database isn't ready yet.
    this.runMaintenance().catch((e) => this.logger.warn(`Startup partition maintenance failed: ${e?.message ?? e}`));
  }

  @Cron('0 15 3 * * *', { name: 'partition-maintenance', timeZone: 'UTC' })
  async scheduled() {
    await this.runMaintenance();
  }

  async runMaintenance(now = new Date()): Promise<MaintenanceResult[]> {
    if (this.running) return [];
    this.running = true;
    try {
      const ahead = Number(process.env.PARTITION_MONTHS_AHEAD ?? '3');
      const results: MaintenanceResult[] = [];
      for (const spec of PARTITIONED_TABLES) {
        results.push(await this.maintainTable(spec, now, Number.isFinite(ahead) && ahead >= 0 ? ahead : 3));
      }
      return results;
    } finally {
      this.running = false;
    }
  }

  private async maintainTable(spec: PartitionedTable, now: Date, monthsAhead: number): Promise<MaintenanceResult> {
    const result: MaintenanceResult = { table: spec.table, ensured: [], dropped: [], defaultRows: 0, errors: [] };

    if (!(await this.isPartitioned(spec.table))) {
      result.errors.push(`${spec.table} is not partitioned (migration not applied?)`);
      return result;
    }

    for (const month of monthsToEnsure(now, monthsAhead)) {
      try {
        const rows = await this.prisma.$queryRaw<{ name: string }[]>`SELECT ensure_monthly_partition(${spec.table}, ${month}::date) AS name`;
        result.ensured.push(rows[0]?.name);
      } catch (error) {
        // Usually: rows for that month already sit in the default partition.
        result.errors.push(`ensure ${month}: ${(error as Error).message}`);
      }
    }

    const retention = spec.retentionEnv ? Number(process.env[spec.retentionEnv] ?? '0') : 0;
    const partitions = await this.listPartitions(spec.table);
    for (const name of partitionsPastRetention(partitions.map((p) => p.name), now, retention)) {
      try {
        // Names come from pg_inherits and match /_yYYYYmMM$/, never user input.
        await this.prisma.$executeRawUnsafe(`ALTER TABLE "${spec.table}" DETACH PARTITION "${name}"`);
        await this.prisma.$executeRawUnsafe(`DROP TABLE "${name}"`);
        result.dropped.push(name);
      } catch (error) {
        result.errors.push(`drop ${name}: ${(error as Error).message}`);
      }
    }

    const defaultRows = await this.prisma.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*) AS n FROM "${spec.table}_default"`,
    ).catch(() => [{ n: 0n }]);
    result.defaultRows = Number(defaultRows[0]?.n ?? 0);

    if (result.defaultRows > 0) {
      this.logger.warn(`${spec.table}_default holds ${result.defaultRows} row(s) outside the monthly partitions`);
    }
    for (const e of result.errors) this.logger.error(`Partition maintenance ${spec.table}: ${e}`);
    if (result.dropped.length) this.logger.warn(`Dropped ${spec.table} partitions past retention: ${result.dropped.join(', ')}`);
    return result;
  }

  async listPartitions(table: string): Promise<PartitionInfo[]> {
    const rows = await this.prisma.$queryRaw<{ name: string; bounds: string; est: number; bytes: bigint }[]>`
      SELECT c.relname AS name,
             pg_get_expr(c.relpartbound, c.oid) AS bounds,
             GREATEST(c.reltuples, 0)::float8 AS est,
             pg_total_relation_size(c.oid) AS bytes
      FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid
      JOIN pg_class p ON p.oid = i.inhparent
      WHERE p.relname = ${table}
      ORDER BY c.relname`;
    return rows.map((r) => ({
      name: r.name,
      bounds: r.bounds,
      month: partitionMonth(r.name),
      estimatedRows: Math.round(Number(r.est)),
      totalBytes: Number(r.bytes),
    }));
  }

  private async isPartitioned(table: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ ok: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM pg_partitioned_table pt JOIN pg_class c ON c.oid = pt.partrelid WHERE c.relname = ${table}) AS ok`;
    return Boolean(rows[0]?.ok);
  }
}
