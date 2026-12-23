# STbackend Troubleshooting Runbook

Operational runbook for diagnosing and resolving production incidents in **STbackend** (NestJS, Prisma, PostgreSQL, Redis, BullMQ, Stellar/Soroban RPC).

---

## 1. Quick Triage Checklist

1. **Check liveness & readiness**:
   - `GET /health` — overall service status
   - `GET /health/ready` — PostgreSQL, Redis, and Stellar RPC readiness
2. **Inspect application logs**:
   - Filter by `level=error` or `correlationId`
   - Look for `PrismaClientKnownRequestError`, `ECONNREFUSED`, `ETIMEDOUT`, or `429 Too Many Requests`
3. **Check recent deployments & migrations**:
   - Verify `npx prisma migrate status` reports no pending or failed migrations.

---

## 2. Database (PostgreSQL & Prisma)

### Symptom: Connection Pool Exhausted (`P2024: Timed out fetching a new connection`)
- **Cause**: High concurrent traffic exceeding `PRISMA_CONNECTION_LIMIT` or long-running transactions holding connections.
- **Mitigation**:
  1. Check active connections:
     ```sql
     SELECT state, count(*) FROM pg_stat_activity GROUP BY state;
     ```
  2. Identify long-running queries (> 5s):
     ```sql
     SELECT pid, now() - query_start AS duration, state, query
     FROM pg_stat_activity
     WHERE state != 'idle' AND now() - query_start > interval '5 seconds'
     ORDER BY duration DESC;
     ```
  3. Tune `PRISMA_CONNECTION_LIMIT` (default `10`) and `PRISMA_POOL_TIMEOUT_SECONDS` (default `10`) in `.env` within PostgreSQL `max_connections`.
  4. Terminate stuck queries if required: `SELECT pg_terminate_backend(<pid>);`.

### Symptom: Slow API Responses / High DB CPU
- **Cause**: Missing indexes, large `OFFSET` pagination scans, or N+1 queries.
- **Mitigation**:
  1. Set `PRISMA_SLOW_QUERY_THRESHOLD_MS=200` to log slow queries.
  2. Run `EXPLAIN (ANALYZE, BUFFERS)` on the offending query.
  3. See `docs/SLOW_QUERY_OPTIMIZATION.md` for cursor pagination and composite index guidelines.

### Symptom: Failed Migration (`P3009` / `P3018`)
- **Mitigation**:
  1. Inspect `_prisma_migrations` for the failed row.
  2. Fix the underlying SQL conflict, then mark resolved:
     ```bash
     npx prisma migrate resolve --applied <migration_name>
     ```

---

## 3. Redis, Cache & BullMQ Queues

### Symptom: Queue Backlog Growing / Delayed Notifications or Emails
- **Cause**: Worker crash, Redis memory pressure, or downstream SMTP/SMS throttling.
- **Mitigation**:
  1. Query `GET /admin/queues/metrics` (see `docs/QUEUE_METRICS_API.md`).
  2. Check Redis memory and eviction policy: `redis-cli INFO memory`.
  3. Inspect failed jobs in BullMQ and retry transient failures after downstream recovery.

### Symptom: Stale Cached Data
- **Cause**: Cache invalidation missed or TTL too long.
- **Mitigation**:
  1. Verify Redis connectivity and key TTLs.
  2. Flush affected namespace keys rather than running `FLUSHALL` in production.

---

## 4. Stellar / Soroban Event Poller

### Symptom: On-Chain Enrollments or Certificates Not Syncing
- **Cause**: Stellar RPC rate limit/downtime or stale `EventPollerCheckpoint`.
- **Mitigation**:
  1. Check `event_poller_checkpoints` table:
     ```sql
     SELECT key, "lastProcessedLedger", "lastPolledAt", "consecutiveWriteFailures", "lastWriteError"
     FROM event_poller_checkpoints;
     ```
  2. Verify `STELLAR_RPC_URL` is reachable and returning latest ledger.
  3. Check `chain_events` where `processed = false` to inspect failed event payloads.
  4. Refer to `docs/EVENT_POLLER.md` for safe replay procedures.

---

## 5. Authentication, Rate Limiting & Webhooks

### Symptom: Unexpected `401 Unauthorized` or Token Refresh Failures
- **Cause**: Clock skew, rotated `JWT_SECRET`, or revoked `Session` / `RefreshToken` family.
- **Mitigation**:
  1. Verify server NTP sync and `JWT_SECRET` consistency across replicas.
  2. Check `sessions` and `refresh_tokens` tables for `revokedAt` timestamps.

### Symptom: `429 Too Many Requests` for Legitimate Users
- **Cause**: Global `RateLimitMiddleware` or `RoleThrottlerGuard` limits (`THROTTLE_TTL`, `THROTTLE_LIMIT`) triggered behind a shared NAT/proxy.
- **Mitigation**:
  1. Ensure `trust proxy` is configured so client IPs are resolved from `X-Forwarded-For`.
  2. Adjust `THROTTLE_LIMIT` and `THROTTLE_TTL` in environment configuration.

### Symptom: Webhook Signature Verification Failing (`401` on `/webhooks/*`)
- **Cause**: Mismatched HMAC-SHA256 secret or raw request body modified before `WebhookSignatureMiddleware`.
- **Mitigation**:
  1. Confirm webhook signing secret matches provider dashboard.
  2. Verify raw body preservation in `main.ts`.

---

## 6. Escalation & Incident Response

| Severity | Definition | Response SLA | Action |
| --- | --- | --- | --- |
| SEV-1 | Full API outage, DB unreachable, payment/enrollment loss | 15 min | Page on-call, open incident channel, halt deploys |
| SEV-2 | Degraded latency (>2s p95), poller lag >100 ledgers, queue backlog | 30 min | Triage via runbook, scale workers/DB pool |
| SEV-3 | Single non-critical endpoint error or isolated job failure | Next business day | Capture logs, file issue with reproduction |
