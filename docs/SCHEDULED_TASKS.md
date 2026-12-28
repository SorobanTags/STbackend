# Scheduled tasks

Issue #203. Code: `src/modules/cron-monitor/scheduled-tasks.*`.

Every `@Cron(...)` job registered with `@nestjs/schedule` can be inspected and
controlled by admins. Run history keeps coming from the cron monitor
(`cron_job_runs`, see `GET /cron-monitor/runs`).

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/admin/scheduled-tasks` | Every task: `schedule`, `active`, `paused` (+ who, when, why), `nextRunAt`, `lastFiredAt`, `lastRun` |
| GET | `/api/v1/admin/scheduled-tasks/:name` | One task plus its next 5 run times and last 10 runs |
| POST | `/api/v1/admin/scheduled-tasks/:name/pause` | Stop it running on schedule. Body: `{ "reason"?: string }` |
| POST | `/api/v1/admin/scheduled-tasks/:name/resume` | Put it back on schedule |
| POST | `/api/v1/admin/scheduled-tasks/:name/run` | Run it now (202). Works on paused tasks. 409 while a run is recorded as `RUNNING` (started within the last 30 min) |

Only jobs with a `name` in their `@Cron` options have stable names; give new
jobs one, e.g. `@Cron('0 * * * *', { name: 'digest-emails' })`.

## Pauses survive restarts

Pauses are stored in `scheduled_task_states`. On boot the service stops every
job marked paused, so a deploy or crash does not quietly resume a task an admin
stopped.

Each replica keeps its own scheduler. A pause or resume applies immediately on
the replica that handled the request and on every replica at its next boot.
With several replicas, restart them (or call the endpoint against each) for the
change to take effect everywhere right away.

## Manual runs

`/run` fires the job's handler in the background and returns at once. Handlers
that use `CronMonitorService.run()` record the run in `cron_job_runs` like a
scheduled one. Every pause, resume and manual run is logged with the admin's id.
