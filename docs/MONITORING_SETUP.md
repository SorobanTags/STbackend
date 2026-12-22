# Backend Monitoring Setup

This guide describes monitoring that exists in the backend. It does not assume
a hosted APM or metrics exporter that is not implemented.

## Existing monitoring surfaces

| Surface | Location | Purpose |
| --- | --- | --- |
| Aggregate readiness | `GET /api/v1/health` | Database, Redis and Meilisearch readiness plus poller status |
| Poller checkpoint | `GET /api/v1/health/checkpoint` | Persisted Stellar event-poller state |
| Queue metrics | `GET /api/v1/queue/metrics` | Admin-only BullMQ queue counts and failure rates |
| Queue dead-letter list | `GET /api/v1/queue/dead-letter` | Admin-only failed jobs |
| Structured application logs | stdout, newline-delimited JSON | Pino/`nestjs-pino` request and application logs |
| Exception reporting | Sentry | Optional server-side exception reporting |
| Docker health checks | `docker-compose.yml` | PostgreSQL, Redis and Meilisearch container checks |
| Scheduled smoke test | `.github/workflows/smoke-test.yml` | Optional deployed health and courses smoke checks |

There is currently no native Prometheus/OpenMetrics endpoint and no built-in
Datadog or OpenTelemetry exporter. Add an exporter only when the external
platform requires one.

## Health monitoring

The aggregate endpoint performs:

- Prisma/PostgreSQL ping;
- Redis `PING` with round-trip time;
- Meilisearch health and round-trip time;
- an informational event-poller checkpoint snapshot.

It returns `200` while all critical dependencies are reachable and `503` when
PostgreSQL, Redis or Meilisearch is down. The event-poller checkpoint remains
informational in the aggregate response; use `/api/v1/health/checkpoint` for
crash-recovery and lag state.

Verify locally:

```bash
curl -i http://localhost:3000/api/v1/health
curl http://localhost:3000/api/v1/health/checkpoint
```

Configure the load balancer, container platform or uptime monitor to require
HTTP `200` from `/api/v1/health`, with a timeout below the application's
request timeout. Inspect `details` and `error` in the response to identify the
failed dependency.

## Application logs

Pino emits newline-delimited JSON to stdout/stderr. `LOG_LEVEL` controls
verbosity:

- production: `info` by default;
- development/test: `debug` by default;
- supported values: `fatal`, `error`, `warn`, `info`, `debug`, `trace`,
  `silent`.

Set `LOG_LEVEL=info` or higher in noisy production environments. Container
platforms should collect stdout/stderr and retain it with the deployment's
central log system.

The request logger adds a correlation ID as `correlationId` and returns it in
the `x-correlation-id` response header. Send or record this header for incident
triage. Authorization headers, cookies, signatures, OTP/TOTP values, passwords,
tokens and recovery codes are redacted.

Example verification:

```bash
curl -i -H 'x-correlation-id: monitor-test-001' \
  http://localhost:3000/api/v1/health

docker compose logs --tail=100 app
```

## Error and exception monitoring

Set `SENTRY_DSN` to enable Sentry. `SENTRY_ENVIRONMENT` and `SENTRY_RELEASE`
identify the deployment. The HTTP exception filter reports status `500` and
higher to Sentry; ordinary `4xx` client errors are not reported.

Sentry events pass through a scrubber that removes authorization, cookies,
passwords, secrets, tokens, API keys, OTP fields, email and phone fields,
removes query strings and strips URL query parameters.

Verify configuration only in a non-production test environment:

```bash
SENTRY_DSN=https://public.example.invalid/1 \
SENTRY_ENVIRONMENT=test \
SENTRY_RELEASE=backend-test \
npm run start:dev
```

When Sentry is empty, application logs remain the primary exception source.

## Queue performance

Poll the admin-protected queue metrics endpoint with a short-lived admin bearer
token or an internal monitoring proxy:

```bash
curl -H "Authorization: Bearer $ADMIN_ACCESS_TOKEN" \
  http://localhost:3000/api/v1/queue/metrics
```

The response contains `active`, `waiting`, `delayed`, `completed`, `failed` and
`paused` counts plus `failureRate` for registered BullMQ queues. Poll every
30-60 seconds, not continuously. If a queue has sustained waiting growth or a
failure rate above 5%, alert and inspect:

```bash
curl -H "Authorization: Bearer $ADMIN_ACCESS_TOKEN" \
  http://localhost:3000/api/v1/queue/dead-letter
```

The queue implementation is backed by Redis, so Redis readiness and queue depth
must be monitored together.

## Database monitoring

Use `/api/v1/health` for basic PostgreSQL availability. For production, also
monitor:

- connection usage and pool saturation;
- long-running queries and lock waits;
- replication lag, if applicable;
- disk and storage consumption;
- migration/app startup failures;
- backup success and restore-verification success.

The Prisma pool variables `PRISMA_CONNECTION_LIMIT` and
`PRISMA_POOL_TIMEOUT_SECONDS` are documented in the environment guide. Monitor
`P2002`, `P2025`, `P2003` and other Prisma failures in logs or Sentry with
careful redaction.

## Resource utilisation

Monitor container or host CPU, memory, disk, file-descriptor and process
restart metrics. Pay special attention to:

- video/upload file processing memory and disk;
- certificate queue worker output in `CERTIFICATE_PDF_DIR`;
- Redis memory and eviction;
- PostgreSQL storage;
- Meilisearch memory and index storage;
- orphaned uploads and temporary processing files.

No application-specific CPU or memory metrics are currently exported.
Use the container runtime or cloud provider for these signals.

## Alert recommendations

Start with alerts that require immediate action:

| Condition | Suggested response |
| --- | --- |
| `/api/v1/health` is non-200 for 2 probes | Page and inspect dependency details |
| Database or Redis health down | Page immediately |
| Meilisearch down | Alert based on search SLO |
| Event-poller `healthy=false` or repeated write failures | Alert and inspect `/api/v1/health/checkpoint` |
| Poller `lastPolledAt` stale | Alert for on-chain synchronization lag |
| Queue waiting/deferred jobs grow for 15 minutes | Investigate Redis/worker capacity |
| Queue failure rate exceeds 5% | Alert and inspect failed/dead-letter jobs |
| 5xx rate or Sentry volume spikes | Page or investigate by correlation ID |
| Container restarts or memory near limit | Alert and inspect logs/resources |
| Database backup or restore verification failure | Page according to backup policy |

Use separate warning and critical thresholds; do not page for short-lived
transient spikes.

## Production configuration example

```bash
NODE_ENV=production
LOG_LEVEL=info
SENTRY_DSN=https://<public-sentry-key>@<host>/<project-id>
SENTRY_ENVIRONMENT=production
SENTRY_RELEASE=<git-commit-or-release>
DATABASE_URL=postgresql://<user>:<password>@<host>:5432/<database>?sslmode=require
REDIS_URL=rediss://:<password>@<redis-host>:6380
MEILISEARCH_HOST=https://meilisearch.internal
MEILISEARCH_API_KEY=<secret>
PRISMA_CONNECTION_LIMIT=20
PRISMA_POOL_TIMEOUT_SECONDS=10
```

Set the secrets through the deployment platform. Do not place Sentry or database
credentials in shell histories or commit a generated `.env`.

## Troubleshooting

### `/api/v1/health` returns 503

Compare `error` and `details` for `database`, `redis` and `meilisearch`.
Verify network/DNS/TLS, credentials and each service independently.

### Health is 200 but the app is unhealthy

The event-poller checkpoint does not force aggregate readiness. Check
`/api/v1/health/checkpoint` and application logs. The separate `/api/v1/queue`
endpoints can reveal Redis or worker backlog.

### Logs contain no correlation ID

Ensure `nestjs-pino`/`LoggerModule` initialized and requests pass through Pino
middleware. Confirm that a load balancer or reverse proxy forwards
`x-correlation-id`; the application generates one when absent.

### Sentry receives no events

Confirm `SENTRY_DSN` is set and valid, the process has network access, and
the failure is `5xx` or an explicitly captured exception. Client `4xx`
responses are intentionally not reported.

### Queue metrics are denied

Use a valid admin access token or an internal authenticated proxy. Do not expose
`/api/v1/queue/metrics` or dead-letter endpoints publicly.

### Docker health checks fail

Run `docker compose ps`, inspect `docker compose logs postgres redis meilisearch`,
and verify the container-specific health command. Restart only the failed
service after checking credentials and storage.
