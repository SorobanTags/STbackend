# Large table partitioning (#246)

## What is partitioned

`analytics_events` is range-partitioned by month on `occurredAt`.
Migration: `20261222040000_partition_analytics_events`.

This table was chosen because:

- it is append-only and is by far the fastest-growing table;
- every read filters on `occurredAt` (`AnalyticsService.boundedRange`), so
  Postgres only scans the months a query touches;
- retention becomes a DETACH and DROP of a whole month, with no huge `DELETE`
  and no vacuum debt.

Layout:

```
analytics_events                    (parent, PARTITION BY RANGE ("occurredAt"))
├── analytics_events_y2026m11       [2026-11-01, 2026-12-01)
├── analytics_events_y2026m12       ...
├── analytics_events_y2027m01 … +3 months ahead
└── analytics_events_default        rows outside every monthly range
```

Postgres requires the partition key in the primary key, so the PK is now
`(id, occurredAt)`, and Prisma declares it as `@@id([id, occurredAt])`. No code
looks events up by `id` alone. Indexes are declared on the parent and cascade to
every partition.

`ensure_monthly_partition(table, month)` is a SQL function that creates the
partition for a month if it is missing. It is safe to call repeatedly.

## Maintenance

`PartitionMaintenanceService` runs at startup and daily at 03:15 UTC. You can
also run it on demand with `POST /admin/database/partitions/maintain` (admin).
It does three things:

1. Creates the partitions for this month and the next `PARTITION_MONTHS_AHEAD`
   months (default 3), so inserts never fall into the default partition in
   normal operation.
2. If `ANALYTICS_EVENTS_RETENTION_MONTHS` is set, detaches and drops partitions
   whose whole month is older than the retention. If it is unset, nothing is
   ever dropped.
3. Warns when `analytics_events_default` holds rows, for example from
   clock-skewed client timestamps. Postgres refuses to create a month's
   partition while rows for that month sit in the default partition. The
   failure is reported in `errors` and the job continues. To fix it, move those
   rows out:

   ```sql
   BEGIN;
   CREATE TEMP TABLE moved AS DELETE FROM analytics_events_default
     WHERE "occurredAt" >= '2027-01-01' AND "occurredAt" < '2027-02-01' RETURNING *;
   SELECT ensure_monthly_partition('analytics_events', '2027-01-01');
   INSERT INTO analytics_events SELECT * FROM moved;
   COMMIT;
   ```

`GET /admin/database/partitions` lists each partition with its bounds,
estimated row count and size.

## Rolling out the migration

The migration copies existing rows into the new partitioned table in a single
transaction, which holds a lock on `analytics_events` while it runs:

- small or medium tables (up to a few million rows): run `prisma migrate deploy` as usual;
- very large tables: run it in a low-traffic window. Ingestion
  (`AnalyticsService` batch `createMany`) is the only writer, so a short pause
  only delays events.

This was tested against Postgres (PGlite 0.2 / PG 17) with this sequence:

1. apply the original table migration and insert sample rows;
2. apply this migration;
3. check that the rows moved into the right monthly partitions, that an old
   timestamp goes to the default partition, and that `ensure_monthly_partition`
   is idempotent;
4. check that `EXPLAIN` on an `occurredAt` range scans only the matching month.

## Adding another table

1. Write a migration with the same shape: rename the table, create the
   partitioned parent with the key in the PK, create the default partition,
   run `ensure_monthly_partition` for the existing months, copy the rows, then
   drop the old table.
2. Add `{ table, retentionEnv }` to `PARTITIONED_TABLES` in
   `src/common/prisma/partition-maintenance.service.ts`.

`admin_audit_logs` is the next candidate. Its retention is handled today by
`AuditLogService`, with `AUDIT_LOG_RETENTION_DAYS`.
