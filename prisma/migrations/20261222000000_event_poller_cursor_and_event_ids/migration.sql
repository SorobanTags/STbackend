-- Migration: event_poller_cursor_and_event_ids
-- Issue #212 — Stellar event polling misses events on restart.
--
-- event_poller_checkpoints.lastCursor stores the paging token of the last
-- processed event so a restart resumes at the exact event, even when a ledger's
-- events were split across pages. The lastGap* columns record a skipped range
-- when the checkpoint fell outside the RPC's retention window.
--
-- chain_events.eventId is the RPC event id; the unique index makes replays after
-- a crash idempotent.

ALTER TABLE "event_poller_checkpoints"
    ADD COLUMN "lastCursor"        TEXT,
    ADD COLUMN "lastGapFromLedger" INTEGER,
    ADD COLUMN "lastGapToLedger"   INTEGER,
    ADD COLUMN "lastGapDetectedAt" TIMESTAMP(3);

ALTER TABLE "chain_events" ADD COLUMN "eventId" TEXT;

CREATE UNIQUE INDEX "chain_events_eventId_key" ON "chain_events"("eventId");
