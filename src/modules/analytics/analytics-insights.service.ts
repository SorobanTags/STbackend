// analytics-insights.service.ts — issue #195: advanced analytics over analytics_events.
//
// Time series, active users (DAU/WAU/MAU), ordered conversion funnels, weekly
// cohort retention and top paths. Each query is bounded by a validated date
// range (AnalyticsService.boundedRange) and uses parameterised SQL; the only
// interpolated identifier is the date_trunc unit, which comes from a whitelist.
import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AnalyticsService } from './analytics.service';
import { TIMESERIES_INTERVALS, TimeseriesInterval } from './dto/insights-query.dto';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_POINTS = 2_200; // e.g. 90 days of hourly buckets
const num = (v: unknown) => (typeof v === 'bigint' ? Number(v) : Number(v ?? 0));
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 10_000) / 100 : 0);

@Injectable()
export class AnalyticsInsightsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly analytics: AnalyticsService,
  ) {}

  /** Event count and unique users per hour/day/week, with empty buckets filled in. */
  async timeseries(input: { from: string; to: string; interval?: TimeseriesInterval; eventType?: string }) {
    const interval = input.interval ?? 'day';
    if (!TIMESERIES_INTERVALS.includes(interval)) throw new BadRequestException('interval must be hour, day or week');
    const { gte, lte } = this.analytics.boundedRange(input.from, input.to);

    const unit = Prisma.raw(`'${interval}'`);
    const typeFilter = input.eventType ? Prisma.sql`AND "eventType" = ${input.eventType}` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<{ bucket: Date; events: bigint; users: bigint }[]>`
      SELECT date_trunc(${unit}, "occurredAt") AS bucket,
             COUNT(*) AS events,
             COUNT(DISTINCT "userId") AS users
      FROM analytics_events
      WHERE "occurredAt" BETWEEN ${gte} AND ${lte} ${typeFilter}
      GROUP BY 1
      ORDER BY 1`;

    const byBucket = new Map(rows.map((r) => [new Date(r.bucket).getTime(), r]));
    const points: { bucket: string; events: number; uniqueUsers: number }[] = [];
    for (let t = truncate(gte, interval); t <= lte.getTime() && points.length < MAX_POINTS; t = step(t, interval)) {
      const row = byBucket.get(t);
      points.push({ bucket: new Date(t).toISOString(), events: row ? num(row.events) : 0, uniqueUsers: row ? num(row.users) : 0 });
    }
    return {
      interval,
      eventType: input.eventType ?? null,
      totalEvents: points.reduce((n, p) => n + p.events, 0),
      points,
    };
  }

  /** Distinct users active in the day, 7 days and 30 days ending at asOf. */
  async activeUsers(asOf?: string) {
    const end = asOf ? new Date(asOf) : new Date();
    if (Number.isNaN(end.getTime())) throw new BadRequestException('asOf must be a valid date');
    const day = new Date(end.getTime() - DAY_MS);
    const week = new Date(end.getTime() - 7 * DAY_MS);
    const month = new Date(end.getTime() - 30 * DAY_MS);

    const [row] = await this.prisma.$queryRaw<{ dau: bigint; wau: bigint; mau: bigint }[]>`
      SELECT COUNT(DISTINCT "userId") FILTER (WHERE "occurredAt" > ${day})  AS dau,
             COUNT(DISTINCT "userId") FILTER (WHERE "occurredAt" > ${week}) AS wau,
             COUNT(DISTINCT "userId") AS mau
      FROM analytics_events
      WHERE "userId" IS NOT NULL AND "occurredAt" > ${month} AND "occurredAt" <= ${end}`;
    const dau = num(row?.dau);
    const wau = num(row?.wau);
    const mau = num(row?.mau);
    return { asOf: end.toISOString(), dau, wau, mau, stickiness: pct(dau, mau) };
  }

  /**
   * Ordered funnel: users who did step 1 in the range, then step 2 after it,
   * then step 3 after that, … all within windowHours of their step 1.
   * Anonymous events (no userId) are ignored.
   */
  async funnel(input: { from: string; to: string; steps: string[]; windowHours?: number }) {
    const steps = input.steps ?? [];
    if (steps.length < 2 || steps.length > 6) throw new BadRequestException('A funnel needs 2–6 steps');
    const { gte, lte } = this.analytics.boundedRange(input.from, input.to);
    const windowHours = input.windowHours ?? 168;

    const ctes: Prisma.Sql[] = [
      Prisma.sql`s1 AS (
        SELECT "userId", MIN("occurredAt") AS t, MIN("occurredAt") AS started
        FROM analytics_events
        WHERE "eventType" = ${steps[0]} AND "userId" IS NOT NULL
          AND "occurredAt" BETWEEN ${gte} AND ${lte}
        GROUP BY "userId")`,
    ];
    for (let i = 1; i < steps.length; i++) {
      const prev = Prisma.raw(`s${i}`);
      const cur = Prisma.raw(`s${i + 1}`);
      ctes.push(Prisma.sql`${cur} AS (
        SELECT e."userId", MIN(e."occurredAt") AS t, p.started
        FROM analytics_events e
        JOIN ${prev} p ON p."userId" = e."userId"
        WHERE e."eventType" = ${steps[i]}
          AND e."occurredAt" >= p.t
          AND e."occurredAt" <= p.started + make_interval(hours => ${windowHours}::int)
        GROUP BY e."userId", p.started)`);
    }
    const counts = steps.map((_, i) => Prisma.raw(`(SELECT COUNT(*) FROM s${i + 1}) AS c${i + 1}`));
    const [row] = await this.prisma.$queryRaw<Record<string, bigint>[]>`
      WITH ${Prisma.join(ctes, ', ')}
      SELECT ${Prisma.join(counts, ', ')}`;

    const users = steps.map((_, i) => num(row?.[`c${i + 1}`]));
    return {
      windowHours,
      steps: steps.map((eventType, i) => ({
        step: i + 1,
        eventType,
        users: users[i],
        conversionFromStart: pct(users[i], users[0]),
        conversionFromPrevious: i === 0 ? 100 : pct(users[i], users[i - 1]),
        dropOff: i === 0 ? 0 : users[i - 1] - users[i],
      })),
      overallConversion: pct(users[users.length - 1], users[0]),
    };
  }

  /**
   * Weekly cohorts by each user's first cohortEvent in the range; for each
   * cohort, the share who did returnEvent in week 0, 1, 2, … after joining.
   */
  async retention(input: { from: string; to: string; cohortEvent?: string; returnEvent?: string; periods?: number }) {
    const { gte, lte } = this.analytics.boundedRange(input.from, input.to);
    const cohortEvent = input.cohortEvent ?? 'signup';
    const returnEvent = input.returnEvent ?? 'page_view';
    const periods = input.periods ?? 8;

    const rows = await this.prisma.$queryRaw<{ cohort: Date; period: number | null; users: bigint }[]>`
      WITH cohort AS (
        SELECT "userId", date_trunc('week', MIN("occurredAt")) AS wk
        FROM analytics_events
        WHERE "eventType" = ${cohortEvent} AND "userId" IS NOT NULL
          AND "occurredAt" BETWEEN ${gte} AND ${lte}
        GROUP BY "userId"
      ),
      activity AS (
        SELECT DISTINCT a."userId", c.wk,
               (EXTRACT(EPOCH FROM (date_trunc('week', a."occurredAt") - c.wk)) / 604800)::int AS period
        FROM analytics_events a
        JOIN cohort c ON c."userId" = a."userId"
        WHERE a."eventType" = ${returnEvent}
          AND a."occurredAt" >= c.wk
          AND a."occurredAt" < c.wk + make_interval(weeks => ${periods}::int)
      )
      SELECT wk AS cohort, NULL::int AS period, COUNT(*) AS users FROM cohort GROUP BY wk
      UNION ALL
      SELECT wk AS cohort, period, COUNT(*) AS users FROM activity GROUP BY wk, period
      ORDER BY cohort, period NULLS FIRST`;

    const cohorts = new Map<number, { size: number; active: number[] }>();
    for (const r of rows) {
      const key = new Date(r.cohort).getTime();
      const entry = cohorts.get(key) ?? { size: 0, active: Array(periods).fill(0) };
      if (r.period === null || r.period === undefined) entry.size = num(r.users);
      else if (r.period >= 0 && r.period < periods) entry.active[r.period] = num(r.users);
      cohorts.set(key, entry);
    }

    const now = Date.now();
    return {
      cohortEvent,
      returnEvent,
      periodUnit: 'week',
      cohorts: [...cohorts.entries()]
        .sort(([a], [b]) => a - b)
        .map(([week, { size, active }]) => ({
          cohortWeek: new Date(week).toISOString(),
          size,
          // Weeks that haven't happened yet are null, not 0%.
          retention: active.map((n, k) => (week + k * 7 * DAY_MS > now ? null : pct(n, size))),
        })),
    };
  }

  /** Most viewed paths with unique visitors. */
  async topPaths(input: { from: string; to: string; limit?: number }) {
    const { gte, lte } = this.analytics.boundedRange(input.from, input.to);
    const limit = Math.min(100, Math.max(1, input.limit ?? 20));
    const rows = await this.prisma.$queryRaw<{ path: string; views: bigint; users: bigint }[]>`
      SELECT path, COUNT(*) AS views, COUNT(DISTINCT COALESCE("userId", "sessionId")) AS users
      FROM analytics_events
      WHERE "eventType" = 'page_view' AND path IS NOT NULL
        AND "occurredAt" BETWEEN ${gte} AND ${lte}
      GROUP BY path
      ORDER BY views DESC, path
      LIMIT ${limit}`;
    return rows.map((r) => ({ path: r.path, views: num(r.views), uniqueVisitors: num(r.users) }));
  }
}

function truncate(d: Date, interval: TimeseriesInterval): number {
  const t = new Date(d);
  t.setUTCMinutes(0, 0, 0);
  if (interval === 'hour') return t.getTime();
  t.setUTCHours(0);
  if (interval === 'day') return t.getTime();
  const dow = (t.getUTCDay() + 6) % 7; // Postgres weeks start on Monday
  return t.getTime() - dow * DAY_MS;
}

function step(t: number, interval: TimeseriesInterval): number {
  return t + (interval === 'hour' ? 3_600_000 : interval === 'day' ? DAY_MS : 7 * DAY_MS);
}
