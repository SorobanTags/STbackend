# Operations

## Graceful shutdown

On `SIGTERM`/`SIGINT` the app:

1. fails readiness (`GET /api/v1/health` returns 503) and keeps serving for `SHUTDOWN_DRAIN_DELAY_MS` (default 5000);
2. stops accepting connections and finishes in-flight requests;
3. runs the Nest shutdown hooks (Prisma, queues) and exits 0.

If this exceeds `SHUTDOWN_TIMEOUT_MS` (default 30000) it exits 1. The
orchestrator's grace period must be longer than that timeout.

## Migration rollback

Every new migration needs a `down.sql` beside `migration.sql` (enforced by a
unit test). Migrations before `20261106130000` have none: restore a backup or
roll forward.

```bash
npm run migrate:rollback                      # dry run: prints the SQL
npm run migrate:rollback -- --yes             # roll back the latest migration
npm run migrate:rollback -- --steps 2 --yes
```

The rollback is one transaction. Take a backup first, as `down.sql` can discard
data, and deploy code that does not need the migration before rolling it back.
A migration that failed midway needs `prisma migrate resolve` instead.

## Blue-green deployment

Requires Docker Compose v2, `flock`, `curl` and a production `.env` at the
repository root.

```bash
docker build -t slbackend:1.2.3 .
scripts/blue-green-deploy.sh slbackend:1.2.3
```

The script migrates, starts the idle colour, waits for it to be healthy,
switches nginx and smoke-tests it. Failure leaves or restores traffic on the old
colour; success stops the old one. To roll back, deploy the previous image.

- Migrations run while the old version serves, so use expand/contract: add
  first, remove in a later release.
- Both colours run briefly together, including scheduled jobs and the event
  poller, so those must tolerate overlap.

## Monitoring

`GET /api/v1/metrics` exposes request duration/count, in-flight requests, CPU,
memory and event-loop delay. It requires `Authorization: Bearer $METRICS_TOKEN`
and is disabled in production without a token. nginx does not expose it.

```bash
mkdir -p deploy/secrets
printf %s "$METRICS_TOKEN" > deploy/secrets/metrics_token
printf %s "https://your-alert-webhook" > deploy/secrets/alert_webhook_url
docker compose -f deploy/docker-compose.monitoring.yml up -d
```

Start this after the first blue-green deploy, which creates the network. Alerts
cover backend down, 5xx rate, p95 latency and event-loop lag.
