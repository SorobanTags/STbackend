-- Feature flags: percentage rollout and user targeting
CREATE TABLE IF NOT EXISTS "FeatureFlag" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "rolloutPercentage" INTEGER NOT NULL DEFAULT 0,
    "targetedUserIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FeatureFlag_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "FeatureFlag_key_key" ON "FeatureFlag"("key");

-- Cron jobs table (existing migration scope)
CREATE TABLE IF NOT EXISTS "CronJob" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "schedule" TEXT NOT NULL,
    "lastRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CronJob_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CronJob_name_key" ON "CronJob"("name");

CREATE INDEX "cron_job_runs_jobName_idx"   ON "cron_job_runs"("jobName");
CREATE INDEX "cron_job_runs_startedAt_idx" ON "cron_job_runs"("startedAt");
CREATE INDEX "cron_job_runs_status_idx"    ON "cron_job_runs"("status");

-- CronJobHeartbeat: tracks the expected run window and last heartbeat per cron job
-- so missed runs can be detected and alerted on.
CREATE TABLE "cron_job_heartbeats" (
    "id"                TEXT NOT NULL,
    "jobName"           TEXT NOT NULL,
    "intervalMinutes"   INTEGER NOT NULL,
    "graceMinutes"      INTEGER NOT NULL DEFAULT 5,
    "lastRunAt"         TIMESTAMP(3),
    "lastAlertedAt"     TIMESTAMP(3),
    "enabled"           BOOLEAN NOT NULL DEFAULT true,
    "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"         TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cron_job_heartbeats_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "cron_job_heartbeats_jobName_key" ON "cron_job_heartbeats"("jobName");
CREATE INDEX "cron_job_heartbeats_lastRunAt_idx" ON "cron_job_heartbeats"("lastRunAt");
