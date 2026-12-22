-- #197 assignment grading
ALTER TABLE "assignments"
  ADD COLUMN "maxScore" INTEGER NOT NULL DEFAULT 100,
  ADD COLUMN "passingScore" INTEGER NOT NULL DEFAULT 60,
  ADD COLUMN "rubric" JSONB,
  ADD COLUMN "dueAt" TIMESTAMP(3),
  ADD COLUMN "latePenaltyPercent" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "assignment_submissions"
  ADD COLUMN "score" DOUBLE PRECISION,
  ADD COLUMN "rawScore" DOUBLE PRECISION,
  ADD COLUMN "rubricScores" JSONB,
  ADD COLUMN "latePenalty" DOUBLE PRECISION,
  ADD COLUMN "gradedBy" TEXT,
  ADD COLUMN "gradedAt" TIMESTAMP(3);

CREATE TABLE "assignment_grade_events" (
    "id" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "gradedBy" TEXT NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "rawScore" DOUBLE PRECISION NOT NULL,
    "latePenalty" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "rubricScores" JSONB,
    "feedback" TEXT NOT NULL,
    "passed" BOOLEAN NOT NULL,
    "regradeReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assignment_grade_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "assignment_grade_events_submissionId_createdAt_idx" ON "assignment_grade_events"("submissionId", "createdAt");

ALTER TABLE "assignment_grade_events"
  ADD CONSTRAINT "assignment_grade_events_submissionId_fkey"
  FOREIGN KEY ("submissionId") REFERENCES "assignment_submissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
