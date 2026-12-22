# Event System Architecture

SorobanLard has **no in-process event bus** (no `EventEmitter2`/CQRS). "Events" in this
backend are four different mechanisms, each with its own producer, transport, consumer and
failure behavior. This page is the map; deeper detail lives in the linked documents.

| # | Mechanism | Transport | Producer | Consumer | Delivery semantics |
|---|---|---|---|---|---|
| 1 | **On-chain contract events** | Soroban RPC `getEvents`, polled every 5 s | SorobanLard Stellar contract | `EventsService` | At-least-once (checkpointed) |
| 2 | **Background jobs** | BullMQ on Redis | Services (`NotificationsService`, certificates controller) | `@Processor` workers | At-least-once, 5 attempts, exponential backoff |
| 3 | **Scheduled jobs** | `@nestjs/schedule` cron | The process itself | Cron services | Best-effort, per instance |
| 4 | **Inbound webhooks / analytics events** | HTTPS `POST` | Payment/SMS providers, the frontend | Middleware + controllers | Provider-defined / fire-and-record |

Related: [EVENT_POLLER.md](EVENT_POLLER.md) (poller internals), [WEBHOOKS.md](WEBHOOKS.md),
[QUEUE_METRICS_API.md](QUEUE_METRICS_API.md).

---

## 1. On-chain events (Stellar to database)

```
Soroban RPC ──getEvents(startLedger, contractIds, limit 100)──▶ StellarService.fetchContractEvents
                                                                   │
                  @Cron(EVERY_5_SECONDS) EventsService.pollEvents ◀┘
                                   │
                   for each event: processEvent()
                       1. insert raw row into chain_events
                       2. run the handler for event.name
                       3. lastProcessedLedger = max(lastProcessedLedger, event.ledger + 1)
                                   │
                   persistCheckpoint() ──▶ event_poller_checkpoints (key "stellar-event-poller")
```

- **Producer:** the SorobanLard contract (`SOROBANLARD_CONTRACT_ID`), read through
  `StellarService` (`STELLAR_RPC_URL`).
- **Consumer / handlers** (`src/modules/events/events.service.ts`):

  | Event | Effect |
  |---|---|
  | `course_registered` | Log only (the course row already exists) |
  | `course_approved` / `course_paused` / `course_archived` | Update `Course.status` (and `approvedAt`) |
  | `student_enrolled` | `Course.totalEnrollments += 1` |
  | `course_completed` | Enrollment `COMPLETED`, progress 100, notification to the student |
  | `certificate_issued` | Notification to the student |
  | `certificate_revoked` | `Certificate.isRevoked = true` |
  | anything else | Warn; the raw event is still stored |

- **Payload (`chain_events`):** `eventName`, `ledger`, `txHash`, `payload` (JSON), optional
  `courseId`, `processed` flag, `createdAt`.
- **Ordering:** events are processed in the order the RPC returns them, one at a time. A
  single poll never overlaps another (`isPolling` guard).
- **Retries and failure:** a handler error aborts the poll before the checkpoint advances,
  so the same range is retried on the next tick (5 s). An RPC failure returns an empty
  list and leaves the checkpoint unchanged. A permanently failing event therefore
  **blocks the poller** at that ledger until fixed. Details and replay procedure:
  [EVENT_POLLER.md](EVENT_POLLER.md).
- **Idempotency:** not guaranteed. `chain_events` has no unique key on `(txHash, eventName)`,
  and `student_enrolled` is a counter increment. Retried or replayed events can duplicate rows
  and inflate counts.
- **Deployment constraint:** run exactly **one** poller instance. There is no distributed lock.

## 2. Background jobs (BullMQ)

Queues are registered in `src/common/queue/queue.module.ts` on the Redis given by `REDIS_URL`
(or `REDIS_HOST`/`REDIS_PORT`/`REDIS_PASSWORD`).

| Queue | Job | Producer | Worker | Payload |
|---|---|---|---|---|
| `notification-email` | `send-notification-email` | `NotificationsService` after it creates a notification (`QueueService.enqueueNotificationEmail`) | `NotificationEmailProcessor` (concurrency 5) | `{ userId, notificationId, to, subject, text, type }` |
| `certificate-pdf` | `render-certificate-pdf` | Certificates controller | `CertificatePdfProcessor` | `{ certificateId }` |
| `video-processing` | `process-video` | Constants and options defined for the upload pipeline | n/a in this module | n/a |

**Retry semantics.** Module-wide defaults (`QUEUE_JOB_ATTEMPTS`, default 5; `QUEUE_RETRY_DELAY_MS`,
default 5000) give **5 attempts with exponential backoff** (5 s, 10 s, 20 s, ...). Completed jobs are
kept for 7 days / 1000 jobs. Failed jobs are **never removed** (`removeOnFail: false`), so
exhausted jobs form the dead-letter set.

**Failure handling.**
- The email processor logs each failed attempt as a warning, and an error with the stack when
  attempts are exhausted.
- `CertificatePdfProcessor` is idempotent: it returns early when `pdfUrl` is already set and
  writes the file to a temp name then renames it. Workers must share `CERTIFICATE_PDF_DIR`.
- If enqueueing an email fails, `NotificationsService` logs the error; the in-app notification
  row is already saved.

**Operations (admin only).** `GET /queue/metrics`, `GET /queue/dead-letter`,
`POST /queue/dead-letter/:queueName/:id/requeue`, `GET /queue/jobs/:id` (under the API prefix).
See [QUEUE_METRICS_API.md](QUEUE_METRICS_API.md).

## 3. Scheduled jobs

Cron schedules (`@nestjs/schedule`), per process:

| Schedule | Job |
|---|---|
| every 5 s | Event poller (section 1) |
| every minute | Restore job runner, quiz session expiry |
| every 5 min | Live-session reminders |
| every 10 min | Lesson drip schedule |
| every 15 min | Cron-monitor stale-run cleanup |
| every 30 min | Admin dashboard refresh |
| hourly | Leaderboard recalculation |
| daily 00:00 | Backups housekeeping, cron-monitor purge |
| daily 02:00 / 03:30 | Database backup / backup verification |
| daily 08:00 | Notification digests |

Cron services can record each run through `CronMonitorService` (`cron_job_runs`: status
`RUNNING | SUCCESS | FAILED | SKIPPED`, duration, message). Because every replica runs its own
crons, scale-out needs a leader/lock for jobs that must run once.

## 4. Inbound webhooks and analytics events

- **Webhooks:** `WebhookSignatureMiddleware` verifies an HMAC-SHA256 signature over the raw body
  for everything under `/webhooks` (per-provider secrets, see [WEBHOOKS.md](WEBHOOKS.md)).
  Unsigned or mismatching requests get `401` before reaching a handler. Providers retry
  according to their own policy, so handlers should be idempotent.
- **Analytics events:** `POST /analytics/events` and `/analytics/events/batch` insert rows into
  `analytics_events` (`eventType`, `userId`, `occurredAt`, payload). This is write-only
  telemetry, not a workflow trigger.

---

## Failure matrix

| Failure | Effect | Recovery |
|---|---|---|
| Soroban RPC down | Poll returns no events, checkpoint kept | Automatic on next tick; events older than RPC retention are lost |
| Database down during poll | Checkpoint write fails, counter increments; polling continues | Automatic; may replay events after a crash |
| Poison event (handler throws) | Poller stuck at that ledger | Fix data/handler or advance the checkpoint manually ([EVENT_POLLER.md](EVENT_POLLER.md#7-manual-backfill--replay)) |
| Redis down | Jobs cannot be enqueued; `/health` reports `redis` down | Restore Redis; in-app notifications still saved |
| SMTP failure | Email job retried 5 times then parked in failed set | Fix SMTP, requeue from the dead-letter endpoint |
| Two pollers running | Duplicate events and double counts | Stop one instance |

## Operational notes

- **Monitoring:** `GET /health/checkpoint` for poller lag and write failures; `GET /queue/metrics`
  for queue depth and failure rate; `cron_job_runs` for scheduled-job history.
- **Alert on:** stale `lastPolledAt`, `consecutiveWriteFailures > 0`, growing failed-job counts,
  unknown event names in `chain_events`.
- **Config:** `STELLAR_RPC_URL`, `SOROBANLARD_CONTRACT_ID`, `REDIS_*`, `QUEUE_JOB_ATTEMPTS`,
  `QUEUE_RETRY_DELAY_MS`, `WEBHOOK_SECRET*`. `EVENT_POLLING_INTERVAL_MS` is **not** read by the code.
- **Adding a new chain event:** add a case to `processEvent`, keep the handler idempotent, add a
  test, and document it in the handler table above and in [EVENT_POLLER.md](EVENT_POLLER.md).
- **Adding a new job:** define the queue/job name in `queue.constants.ts`, register the queue in
  `QueueModule`, make the processor idempotent, and rely on the default retry policy.
