-- #208: persist video transcode state and results
CREATE TYPE "VideoTranscodeStatus" AS ENUM ('QUEUED', 'PROCESSING', 'READY', 'FAILED');

CREATE TABLE "video_transcodes" (
    "id" TEXT NOT NULL,
    "videoId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "status" "VideoTranscodeStatus" NOT NULL DEFAULT 'QUEUED',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "sourcePath" TEXT NOT NULL,
    "queueJobId" TEXT,
    "externalJobId" TEXT,
    "variants" JSONB,
    "failureReason" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "video_transcodes_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "video_transcodes_videoId_key" ON "video_transcodes"("videoId");
CREATE UNIQUE INDEX "video_transcodes_externalJobId_key" ON "video_transcodes"("externalJobId");
CREATE INDEX "video_transcodes_status_idx" ON "video_transcodes"("status");
