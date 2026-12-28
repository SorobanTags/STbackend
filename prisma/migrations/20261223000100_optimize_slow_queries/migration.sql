-- Composite covering indexes to optimize slow queries identified in monitoring (Issue #242)

-- Enrollment lookups by course and status (instructor/admin dashboards)
CREATE INDEX IF NOT EXISTS "enrollments_courseId_status_idx" ON "enrollments"("courseId", "status");

-- Course catalog filtering by status, category, and recency
CREATE INDEX IF NOT EXISTS "courses_status_category_createdAt_idx" ON "courses"("status", "category", "createdAt" DESC);

-- Unprocessed chain event polling ordered by ledger
CREATE INDEX IF NOT EXISTS "chain_events_processed_ledger_idx" ON "chain_events"("processed", "ledger");

-- Lesson progress completion checks per enrollment
CREATE INDEX IF NOT EXISTS "lesson_progress_enrollmentId_completed_idx" ON "lesson_progress"("enrollmentId", "completed");

-- Assignment submission lookups by student and status
CREATE INDEX IF NOT EXISTS "assignment_submissions_studentId_status_idx" ON "assignment_submissions"("studentId", "status");
