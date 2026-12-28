-- #205 soft deletes
ALTER TABLE "courses" ADD COLUMN "deletedAt" TIMESTAMP(3), ADD COLUMN "deletedBy" TEXT;
CREATE INDEX "courses_deletedAt_idx" ON "courses"("deletedAt");

ALTER TABLE "course_reviews" ADD COLUMN "deletedAt" TIMESTAMP(3), ADD COLUMN "deletedBy" TEXT;
CREATE INDEX "course_reviews_deletedAt_idx" ON "course_reviews"("deletedAt");

-- #207 file processing queue
CREATE TYPE "UploadedFileStatus" AS ENUM ('PENDING', 'PROCESSING', 'READY', 'QUARANTINED', 'FAILED');

CREATE TABLE "uploaded_files" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "subfolder" TEXT NOT NULL,
    "pendingPath" TEXT NOT NULL,
    "originUrl" TEXT,
    "status" "UploadedFileStatus" NOT NULL DEFAULT 'PENDING',
    "sha256" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "failureReason" TEXT,
    "queueJobId" TEXT,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "uploaded_files_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "uploaded_files_ownerId_idx" ON "uploaded_files"("ownerId");
CREATE INDEX "uploaded_files_status_idx" ON "uploaded_files"("status");
