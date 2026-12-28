// query-logger.ts — issue #245: database query logging.
//
// DB_QUERY_LOG controls what is logged:
//   off  — nothing (stats only)
//   slow — queries slower than DB_SLOW_QUERY_MS (default 500) at WARN  [default]
//   all  — every query at DEBUG, slow ones still at WARN
// Parameters are not logged unless DB_QUERY_LOG_PARAMS=true: they hold user
// data (emails, tokens, wallet addresses). Long SQL is truncated.
//
// Independently of logging, it keeps per-statement stats (by a normalised
// fingerprint) so the slowest and most frequent queries can be inspected at
// GET /admin/database/queries.

export type QueryLogMode = 'off' | 'slow' | 'all';

export interface QueryEvent {
  query: string;
  params?: string;
  duration: number;
  target?: string;
  timestamp?: Date;
}

export interface QueryLoggerOptions {
  mode: QueryLogMode;
  slowMs: number;
  logParams: boolean;
  maxQueryLength: number;
  maxFingerprints: number;
}

export interface QueryStat {
  fingerprint: string;
  calls: number;
  totalMs: number;
  avgMs: number;
  maxMs: number;
  slowCalls: number;
  lastSeenAt: string;
}

type Sink = { debug: (m: string) => void; warn: (m: string) => void };

export function queryLoggerOptionsFromEnv(env: Record<string, string | undefined> = process.env): QueryLoggerOptions {
  const mode = (env.DB_QUERY_LOG ?? 'slow').trim().toLowerCase();
  const slowMs = Number(env.DB_SLOW_QUERY_MS ?? '500');
  if (!['off', 'slow', 'all'].includes(mode)) throw new Error('DB_QUERY_LOG must be off, slow or all');
  if (!Number.isFinite(slowMs) || slowMs < 0) throw new Error('DB_SLOW_QUERY_MS must be a non-negative number');
  return {
    mode: mode as QueryLogMode,
    slowMs,
    logParams: (env.DB_QUERY_LOG_PARAMS ?? '').trim().toLowerCase() === 'true',
    maxQueryLength: 2_000,
    maxFingerprints: 500,
  };
}

/**
 * Collapses literals, numbers, $n placeholders and IN-lists so the same
 * statement with different values groups together.
 */
export function fingerprint(sql: string): string {
  return sql
    .replace(/'(?:[^']|'')*'/g, '?')
    .replace(/\$\d+/g, '?')
    .replace(/\b\d+(\.\d+)?\b/g, '?')
    .replace(/\(\s*\?(?:\s*,\s*\?)*\s*\)/g, '(?...)')
    .replace(/\s+/g, ' ')
    .trim();
}

export class QueryLogger {
  private readonly stats = new Map<string, { calls: number; totalMs: number; maxMs: number; slowCalls: number; lastSeenAt: Date }>();
  private totals = { queries: 0, slow: 0, since: new Date() };

  constructor(
    readonly options: QueryLoggerOptions,
    private readonly sink: Sink,
  ) {}

  record(event: QueryEvent): void {
    const duration = Number(event.duration) || 0;
    const slow = duration >= this.options.slowMs;
    this.totals.queries++;
    if (slow) this.totals.slow++;

    const fp = fingerprint(event.query);
    let stat = this.stats.get(fp);
    if (!stat) {
      if (this.stats.size >= this.options.maxFingerprints) this.evictLeastUsed();
      stat = { calls: 0, totalMs: 0, maxMs: 0, slowCalls: 0, lastSeenAt: new Date() };
      this.stats.set(fp, stat);
    }
    stat.calls++;
    stat.totalMs += duration;
    stat.maxMs = Math.max(stat.maxMs, duration);
    if (slow) stat.slowCalls++;
    stat.lastSeenAt = event.timestamp ?? new Date();

    if (this.options.mode === 'off') return;
    if (slow) this.sink.warn(this.format('slow query', event, duration));
    else if (this.options.mode === 'all') this.sink.debug(this.format('query', event, duration));
  }

  snapshot(limit = 20) {
    const all: QueryStat[] = [...this.stats.entries()].map(([fp, s]) => ({
      fingerprint: fp,
      calls: s.calls,
      totalMs: Math.round(s.totalMs),
      avgMs: Math.round((s.totalMs / s.calls) * 10) / 10,
      maxMs: s.maxMs,
      slowCalls: s.slowCalls,
      lastSeenAt: s.lastSeenAt.toISOString(),
    }));
    const top = (key: keyof QueryStat) => [...all].sort((a, b) => (b[key] as number) - (a[key] as number)).slice(0, limit);
    return {
      mode: this.options.mode,
      slowThresholdMs: this.options.slowMs,
      since: this.totals.since.toISOString(),
      totalQueries: this.totals.queries,
      slowQueries: this.totals.slow,
      distinctStatements: all.length,
      slowest: top('maxMs'),
      mostTime: top('totalMs'),
      mostFrequent: top('calls'),
    };
  }

  reset(): void {
    this.stats.clear();
    this.totals = { queries: 0, slow: 0, since: new Date() };
  }

  private format(kind: string, event: QueryEvent, duration: number): string {
    const sql = event.query.length > this.options.maxQueryLength
      ? `${event.query.slice(0, this.options.maxQueryLength)}… (${event.query.length} chars)`
      : event.query;
    const params = this.options.logParams && event.params ? ` params=${event.params.slice(0, 1_000)}` : '';
    return `${kind} ${duration}ms: ${sql.replace(/\s+/g, ' ')}${params}`;
  }

  private evictLeastUsed(): void {
    let victim: string | undefined;
    let fewest = Infinity;
    for (const [fp, s] of this.stats) {
      if (s.calls < fewest) {
        fewest = s.calls;
        victim = fp;
      }
    }
    if (victim) this.stats.delete(victim);
  }
}
