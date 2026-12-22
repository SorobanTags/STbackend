-- #209 progressive enrollment: gate modules on completing earlier ones
ALTER TABLE "course_drip_configs" ADD COLUMN "requireModuleCompletion" BOOLEAN NOT NULL DEFAULT false;

-- #203 scheduled tasks: admin pause state that survives restarts
CREATE TABLE "scheduled_task_states" (
    "name" TEXT NOT NULL,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "pausedBy" TEXT,
    "pausedAt" TIMESTAMP(3),
    "reason" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scheduled_task_states_pkey" PRIMARY KEY ("name")
);

-- #206 content search: expression indexes matching ContentSearchService's WHERE clauses
CREATE INDEX "lessons_fts_idx" ON "lessons"
  USING GIN (to_tsvector('english', "title" || ' ' || coalesce("description", '') || ' ' || coalesce("content", '')));
CREATE INDEX "questions_fts_idx" ON "questions"
  USING GIN (to_tsvector('english', "title" || ' ' || "content"));
