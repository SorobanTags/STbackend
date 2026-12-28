-- #246 Partition analytics_events by month on "occurredAt".
--
-- analytics_events is append-only and every read filters on "occurredAt"
-- (AnalyticsService.boundedRange), so monthly range partitions let Postgres
-- prune to the months a query touches, keep indexes small, and make retention
-- a cheap DETACH/DROP of whole months instead of a huge DELETE.
--
-- Postgres requires the partition key in the primary key, so the PK becomes
-- ("id", "occurredAt"). No code looks events up by id alone.
--
-- The existing rows are copied into the new table inside this migration; on a
-- very large table run it in a low-traffic window (see docs/DATABASE_PARTITIONING.md).

-- 1. Helper: create the monthly partition containing `month` if it is missing.
CREATE OR REPLACE FUNCTION ensure_monthly_partition(parent_table TEXT, month DATE)
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
  start_date DATE := date_trunc('month', month)::DATE;
  end_date   DATE := (date_trunc('month', month) + INTERVAL '1 month')::DATE;
  part_name  TEXT := format('%s_y%sm%s', parent_table, to_char(start_date, 'YYYY'), to_char(start_date, 'MM'));
BEGIN
  IF to_regclass(format('%I', part_name)) IS NULL THEN
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF %I FOR VALUES FROM (%L) TO (%L)',
      part_name, parent_table, start_date, end_date
    );
  END IF;
  RETURN part_name;
END;
$$;

-- 2. Move the existing table aside.
ALTER TABLE "analytics_events" RENAME TO "analytics_events_unpartitioned";
ALTER TABLE "analytics_events_unpartitioned" RENAME CONSTRAINT "analytics_events_pkey" TO "analytics_events_unpartitioned_pkey";
DROP INDEX IF EXISTS "analytics_events_eventType_idx";
DROP INDEX IF EXISTS "analytics_events_userId_idx";
DROP INDEX IF EXISTS "analytics_events_occurredAt_idx";
DROP INDEX IF EXISTS "analytics_events_eventType_occurredAt_idx";

-- 3. Partitioned parent with the same columns.
CREATE TABLE "analytics_events" (
    "id" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "userId" TEXT,
    "sessionId" TEXT,
    "path" TEXT,
    "properties" JSONB,
    "userAgent" TEXT,
    "ipAddress" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "analytics_events_pkey" PRIMARY KEY ("id", "occurredAt")
) PARTITION BY RANGE ("occurredAt");

-- Indexes on the parent cascade to every partition.
CREATE INDEX "analytics_events_eventType_idx" ON "analytics_events"("eventType");
CREATE INDEX "analytics_events_userId_idx" ON "analytics_events"("userId");
CREATE INDEX "analytics_events_occurredAt_idx" ON "analytics_events"("occurredAt");
CREATE INDEX "analytics_events_eventType_occurredAt_idx" ON "analytics_events"("eventType", "occurredAt");

-- Catches rows outside every monthly partition (e.g. clock-skewed client timestamps).
CREATE TABLE "analytics_events_default" PARTITION OF "analytics_events" DEFAULT;

-- 4. Monthly partitions from the oldest stored event through three months ahead.
DO $$
DECLARE
  first_month DATE := date_trunc('month', COALESCE((SELECT MIN("occurredAt") FROM "analytics_events_unpartitioned"), now()))::DATE;
  last_month  DATE := date_trunc('month', now() + INTERVAL '3 months')::DATE;
  m DATE := first_month;
BEGIN
  WHILE m <= last_month LOOP
    PERFORM ensure_monthly_partition('analytics_events', m);
    m := (m + INTERVAL '1 month')::DATE;
  END LOOP;
END;
$$;

-- 5. Copy rows, then drop the old table.
INSERT INTO "analytics_events" ("id", "eventType", "userId", "sessionId", "path", "properties", "userAgent", "ipAddress", "occurredAt", "createdAt")
SELECT "id", "eventType", "userId", "sessionId", "path", "properties", "userAgent", "ipAddress", "occurredAt", "createdAt"
FROM "analytics_events_unpartitioned";

DROP TABLE "analytics_events_unpartitioned";
