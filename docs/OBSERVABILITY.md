# Observability and backups

## Log aggregation (ELK)

```bash
docker compose -f docker-compose.yml -f docker-compose.elk.yml up -d
```

Filebeat reads the app container's output, Logstash parses the Pino JSON, and
Elasticsearch stores it in the `logs-sorobantags-default` data stream. In Kibana
(http://localhost:5601), create a data view for `logs-sorobantags-*`. Parsed fields
are under `app`; use `app.correlationId` to follow one request.

This stack is for local use: it has no authentication and needs about 2 GB of
memory. In production, enable Elasticsearch security and TLS, and set a lifecycle
policy with a delete phase, since the default policy keeps logs indefinitely.

## Performance monitoring

`GET /api/v1/metrics` returns Prometheus text: request duration histograms by
route and status, memory, CPU, uptime and backup results. It returns 404 until
`METRICS_TOKEN` is set, then requires it as a bearer token:

```yaml
scrape_configs:
  - job_name: sorobantags
    metrics_path: /api/v1/metrics
    authorization:
      credentials: <METRICS_TOKEN>
    static_configs:
      - targets: ['app:3000']
```

Metrics are per process, so scrape each replica. Requests taking at least
`APM_SLOW_REQUEST_MS` (default 1000) are logged as warnings.

## Automated database backups

With `BACKUP_ENABLED=true` and `BACKUP_S3_BUCKET` set, the app dumps the database
to S3 daily at 02:00 UTC and removes backups older than `BACKUP_RETENTION_DAYS`.
The Docker image includes the PostgreSQL 16 client, which supports servers up to
version 16; upgrade the client before upgrading the server beyond that.

Alert on `increase(database_backup_runs_total{result="failed"}[1d]) > 0`. The
counters reset when the process restarts. See
[restore verification](DATABASE_BACKUP_VERIFICATION.md) for restore testing.
