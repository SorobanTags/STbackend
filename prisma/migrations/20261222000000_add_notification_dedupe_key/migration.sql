-- Existing rows keep a NULL key; NULLs are distinct, so they never conflict.
ALTER TABLE "notifications" ADD COLUMN "dedupeKey" TEXT;

CREATE UNIQUE INDEX "notifications_userId_dedupeKey_key" ON "notifications"("userId", "dedupeKey");
