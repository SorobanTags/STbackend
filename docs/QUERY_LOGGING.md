# Database query logging (#245)

`PrismaService` subscribes to Prisma's `query`, `warn` and `error` events and
passes every query to `QueryLogger` (`src/common/prisma/query-logger.ts`).

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `DB_QUERY_LOG` | `slow` | `off`: no query lines (stats are still kept). `slow`: queries at or above the threshold are logged at WARN. `all`: every query at DEBUG, and slow ones still at WARN. |
| `DB_SLOW_QUERY_MS` | `500` | The slow-query threshold, in milliseconds. |
| `DB_QUERY_LOG_PARAMS` | `false` | Adds the bound parameters to the line. They contain user data such as emails, tokens and wallet addresses, so use this only when debugging locally. |

An invalid value stops the app at startup rather than being silently ignored.
Statements longer than 2,000 characters are truncated in the log line.

Example line (logger context `SQL`):

```
WARN [SQL] slow query 812ms: SELECT "public"."enrollments"."id", ... WHERE "courseId" = $1 LIMIT $2 OFFSET $3
```

## Per-statement stats

Each query is grouped under a fingerprint: string and number literals, `$n`
placeholders and `IN (...)` lists are collapsed, so the same statement with
different values counts as one. Each instance keeps at most 500 fingerprints and
evicts the least-used one when full.

| Endpoint (admin) | Purpose |
| --- | --- |
| `GET /admin/database/queries?limit=20` | Totals since start or the last reset, plus the slowest statements, the ones using the most total time, and the most frequent ones. |
| `DELETE /admin/database/queries` | Reset the stats, for example before measuring a change. |

The stats belong to one process. Behind a load balancer, each instance reports its own.

Postgres-level tools still apply and see across instances: `pg_stat_statements`
and `log_min_duration_statement` (see `backend-performance-limits.md`).
