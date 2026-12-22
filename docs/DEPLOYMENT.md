# Production Deployment Guide

How to deploy the SorobanLard backend (NestJS 10, Prisma, PostgreSQL, Redis, Meilisearch) to
production, verify it, and roll back. Related: [EVENT_SYSTEM.md](EVENT_SYSTEM.md),
[DATABASE_SCHEMA.md](DATABASE_SCHEMA.md), [RATE_LIMITING.md](RATE_LIMITING.md),
[DATABASE_BACKUP_VERIFICATION.md](DATABASE_BACKUP_VERIFICATION.md), `.env.example`.

## 1. Prerequisites

| Component | Requirement |
|---|---|
| Runtime | Node.js 20 (`.nvmrc`; the `Dockerfile` uses `node:20-alpine`) |
| PostgreSQL | 15+ (CI and docker-compose use 15); automated backups enabled |
| Redis | 7+; used by BullMQ queues and the cache. Persistence (AOF/RDB) recommended so queued jobs survive restarts |
| Meilisearch | v1.5+, with a master/API key; used for course search and health checks |
| Stellar | RPC + Horizon URLs, the deployed `SOROBANLARD_CONTRACT_ID`, `STELLAR_NETWORK=mainnet` |
| SMTP | A working provider (startup validation requires it) |
| Storage | S3-compatible bucket and/or a persistent volume for uploads and `CERTIFICATE_PDF_DIR` shared by all workers |
| TLS | Terminate HTTPS at a load balancer/reverse proxy; forward the client IP (see section 3) |

## 2. Environment configuration

Configuration is validated at boot (`src/config/env.validation.ts`); the process refuses to start
if a required variable is missing or malformed. Copy `.env.example` and set:

**Required:** `JWT_SECRET`, `JWT_REFRESH_SECRET` (long random, different from each other),
`DATABASE_URL`, `STELLAR_RPC_URL`, `STELLAR_HORIZON_URL`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`,
`SMTP_PASS`, `EMAIL_FROM`, `CAPTCHA_SECRET_KEY`.

**Production-relevant:**

| Group | Variables |
|---|---|
| Server | `NODE_ENV=production`, `PORT`, `API_PREFIX` (default `api/v1`), `FRONTEND_URL` (CORS origin), `APP_BASE_URL`, `PUBLIC_API_URL` |
| Chain | `STELLAR_NETWORK`, `SOROBANLARD_CONTRACT_ID`, `USDC_TOKEN_ADDRESS` |
| Redis | `REDIS_URL` or `REDIS_HOST`/`REDIS_PORT`/`REDIS_PASSWORD`; `QUEUE_JOB_ATTEMPTS`, `QUEUE_RETRY_DELAY_MS` |
| Search | `MEILISEARCH_HOST`, `MEILISEARCH_API_KEY` |
| Storage | `S3_*`, `CDN_*`, `UPLOAD_DIR`, `CERTIFICATE_PDF_DIR`, `MAX_FILE_SIZE_MB` |
| Rate limiting | `RATE_LIMIT_*`, `ROLE_THROTTLE_*`, `PUBLIC_RATE_LIMIT_*` ([RATE_LIMITING.md](RATE_LIMITING.md)) |
| Webhooks | `WEBHOOK_SECRET` and `WEBHOOK_SECRET_<PROVIDER>` ([WEBHOOKS.md](WEBHOOKS.md)) |
| Observability | `LOG_LEVEL`, `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE` |
| Database pool | `PRISMA_CONNECTION_LIMIT`, `PRISMA_POOL_TIMEOUT_SECONDS` |

Rules: never commit real secrets; inject them from your secret manager; swagger (`/docs`) is
disabled when `NODE_ENV=production`; rotate JWT secrets with a planned logout of active sessions.

## 3. Reverse proxy and client IPs

The rate limiters key on `req.ip`. Behind a load balancer all clients appear as the proxy's IP
unless Express `trust proxy` is configured, which would put everyone in one bucket. `main.ts` does
**not** currently set `trust proxy`; before going live behind a proxy either configure it for your
topology or verify that `req.ip` is the real client address. Also set `RATE_LIMIT_EXEMPT_IPS` for
trusted health probes only.

## 4. Build and release

The repository ships a two-stage `Dockerfile` (build with `prisma generate` + `nest build`, then a
slim runtime image running `node dist/main` on port 3000).

1. **Pre-merge gates (CI, `.github/workflows/ci.yml`):** lint, OpenAPI tag coverage, `prisma
   migrate deploy` on a clean database, **schema drift check** (`prisma migrate diff`), build, tests.
   Do not release a commit whose CI is red.
2. **Tag and build the image** (example):

   ```bash
   docker build -t registry.example.com/sorobanlard-backend:<git-sha> .
   docker push registry.example.com/sorobanlard-backend:<git-sha>
   ```

3. **Back up before migrating:** take a fresh PostgreSQL snapshot (see
   [DATABASE_BACKUP_VERIFICATION.md](DATABASE_BACKUP_VERIFICATION.md)).
4. **Apply migrations once per release,** from one job, not from every replica:

   ```bash
   npx prisma migrate deploy
   ```

   Migrations in `prisma/migrations` must be backward compatible with the *previous* app version
   (add columns/tables first, remove them in a later release) so a rollback of the app is safe.
5. **Roll out the app.** Start one instance first, verify (section 5), then scale to the target
   replica count with a rolling update. Set `SENTRY_RELEASE` to the image tag or SHA.
6. **Event poller:** run it on **exactly one** instance (see [EVENT_SYSTEM.md](EVENT_SYSTEM.md)); the
   same applies to cron jobs that must run once. Everything else is safe to scale horizontally,
   except the in-memory rate limiters, which count per instance.
7. **Shared storage:** mount the same `CERTIFICATE_PDF_DIR` on all API/worker instances.

`docker-compose.yml` is for local development (it runs `migrate deploy` then `start:dev` with
default credentials) and must not be used for production.

## 5. Health checks and verification

Endpoints live under the API prefix (default `/api/v1`):

| Endpoint | Use |
|---|---|
| `GET /api/v1/health` | Readiness: Postgres, Redis, Meilisearch, event-poller checkpoint. Use for load balancer / orchestrator probes |
| `GET /api/v1/health/checkpoint` | Poller state: `lastProcessedLedger`, `lastPolledAt`, `healthy`. Use for alerting, not routing |
| `GET /api/v1/queue/metrics` | Admin: queue depth and failure rate |

Post-deploy checklist:

- [ ] `/api/v1/health` returns `200` with `database`, `redis`, `meilisearch` all `up`.
- [ ] `/api/v1/health/checkpoint` shows a recent `lastPolledAt` and `healthy: true`.
- [ ] `GET /api/v1/courses` returns `200` (public read path) and responses carry `X-RateLimit-*` headers.
- [ ] Logs show `Application is running`, no env validation errors, no repeating `Event polling failed`.
- [ ] Sentry receives the new release; error rate is flat.
- [ ] Run the *Post-deploy smoke test* workflow (`.github/workflows/smoke-test.yml`) with the base URL.
  Note it requests `/health` without the API prefix; if the prefix is `api/v1` the correct path is
  `/api/v1/health`, so confirm the workflow matches your routing.

## 6. Rollback

| Situation | Action |
|---|---|
| Bad app release, no new migration | Redeploy the previous image tag |
| Bad app release with an additive migration | Redeploy the previous image; leave the migration in place (additive changes are compatible) |
| Destructive/incompatible migration | Restore the pre-migration database snapshot, then redeploy the previous image. **Prisma has no automatic down-migration**, and data written after the migration is lost on restore |
| Event poller misbehaving | Stop the poller instance; if needed rewind the checkpoint ([EVENT_POLLER.md](EVENT_POLLER.md)) |
| Rate limiting blocking real users | Raise the relevant `*_MAX`/`*_LIMIT` and redeploy, or set `PUBLIC_RATE_LIMIT_ENABLED=false` temporarily |

Decide on rollback within the first monitoring window (suggested 30 minutes), keep the previous
image available for at least two releases, and record the incident.

## 7. Observability

- **Logs:** structured JSON via `nestjs-pino`; `LOG_LEVEL` defaults to `info` in production.
  Rate-limit rejections log at `warn` (`Rate limit exceeded`, `Public rate limit exceeded`).
- **Errors:** Sentry (`SENTRY_DSN`, `SENTRY_RELEASE`).
- **Metrics/alerts to configure:** readiness failures, 5xx rate, p95 latency, 429 rate, poller
  `lastPolledAt` age and `consecutiveWriteFailures`, BullMQ failed-job count, Postgres connections
  and disk, Redis memory, backup job success (`cron_job_runs`).
- **Audit:** admin actions are stored in `admin_audit_logs`.

## 8. Security checklist

- [ ] Secrets from a secret manager; none in the image or repo
- [ ] `NODE_ENV=production`, Swagger off, `FRONTEND_URL` set to the real origin
- [ ] Database and Redis not publicly reachable; TLS in transit
- [ ] Webhook secrets set; the SMS callback is exposed only with equivalent verification
- [ ] `trust proxy` / client IP handling verified (section 3)
- [ ] Backups running and restore tested
