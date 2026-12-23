# Backup and restore runbook

Use a course or enrollment restore for a limited data issue. For PostgreSQL
loss or widespread corruption, restore a trusted archive into a **new isolated
database**. Keep the original intact until recovery is accepted. A database
dump excludes cluster roles, object storage, Redis, search indexes, secrets
and external ledger state. Plan their recovery separately.

## 1. Check the nightly backup

The [database backup service](../src/modules/backups/db-backup.service.ts)
runs at 02:00 UTC when enabled. Set the following in the deployment environment.

| Setting | Purpose |
| --- | --- |
| `BACKUP_ENABLED=true` | Enable the scheduled database dump. |
| `DATABASE_URL` | Source PostgreSQL connection with read access to all required objects. |
| `BACKUP_S3_BUCKET`, `BACKUP_S3_PREFIX` | Private destination bucket and dedicated prefix (default `database-backups`). |
| `AWS_REGION`, optional `BACKUP_S3_ENDPOINT` | Storage region and optional compatible endpoint. |
| `BACKUP_RETENTION_DAYS` | Positive retention period, default 30 days. |

Provide compatible PostgreSQL client tools in the runtime and enough private
temporary disk space. Use workload credentials scoped to the backup location.
The service needs upload, listing and rotation permissions. The verifier needs
listing and read access. Restrict deletion to the dedicated prefix, encrypt
storage and retain a protected recovery copy outside routine rotation.

The service creates a custom-format dump, rejects empty archives, lists the
archive with pg_restore, uploads a SHA-256 checksum and rotates old objects.
Check the job log for SUCCESS, the object key, nonzero size and timestamp.
Treat FAILED, SKIPPED or a missing expected object as a coverage gap. Investigate
permissions, free space, client versions and connectivity before retrying.
Keep the last verified copy.

## 2. Take a manual snapshot

These Bash examples assume an approved operator host with PostgreSQL tools,
sha256sum and preconfigured libpq service profiles. Configure `st_source` with
the source database and a read-only role. Configure `st_recovery` on a separate
recovery host with a role that cannot reach production. Supply credentials via
a protected password file. Keep archives off the repository and application
web root.

Run in an encrypted private backup directory. Check the displayed identity
against the approved source before proceeding.

```bash
PGSERVICE=st_source psql -X -w -c 'SELECT current_database(), current_user, inet_server_addr(), inet_server_port()'
```

```bash
(
  set -eu
  umask 077
  dir=$(mktemp -d ./st-snapshot.XXXXXXXX)
  cd "$dir"
  PGSERVICE=st_source pg_dump -w -Fc -f database.dump
  test -s database.dump
  pg_restore --list database.dump > archive.list
  sha256sum database.dump > database.dump.sha256
  pwd
)
```

Store the archive in approved encrypted storage. Record its UTC snapshot time,
source, release revision, object version, size and checksum in a protected
inventory. Keep a trusted checksum independently of the archive. Listing the
archive checks readability only.

## 3. Verify scheduled backups

Follow the [scratch verification guide](DATABASE_BACKUP_VERIFICATION.md).
The 03:30 UTC job uses `BACKUP_VERIFY_ENABLED=true` and a disposable
`BACKUP_VERIFY_DATABASE_URL`. **It drops the scratch public schema.** Verify
the actual host and database even when URLs differ. Never point it at the
source or a recovery candidate.

With an [admin access token](API_AUTHENTICATION.md), use
`POST /api/v1/backups/database/verify` to verify the latest dump, then
`GET /api/v1/backups/database/verify/status` for the last result on that
instance. Check `data.state`, `backupKey`, `checksumVerified` and `integrity`
inside the response data. HTTP 200 alone is insufficient. Status can be empty
after restart. If the checksum was unavailable, verify independently before
promotion. The latest dump may already contain corruption.

## 4. Restore a selected recovery point

1. Record the incident time and acceptable data loss with the service owner.
   Stop writes, job consumers, scheduled tasks and event polling. Preserve the
   current database and capture a final snapshot if feasible.
2. Select a known-good version from before the incident. Download it as
   `database.dump` in a private directory. For a manual backup, bring the
   trusted checksum file alongside it. For a scheduled object, verify against
   its stored SHA-256 using the storage provider's checksum validation.
   S3 SHA-256 values use Base64 while sha256sum prints hexadecimal. Stop on
   mismatch or uncertain provenance. Only restore trusted archives.
3. Provision a fresh empty database named `st_recovery_candidate` from
   template0 with compatible PostgreSQL and extensions. Point the recovery
   profile at it. Confirm the server identity and absence of application
   tables before running the restore.

```bash
# For the manual archive only
sha256sum -c database.dump.sha256
```

```bash
PGSERVICE=st_recovery psql -X -w -c 'SELECT current_database(), current_user, inet_server_addr(), inet_server_port()'
PGSERVICE=st_recovery psql -X -w -c '\dt public.*'
```

After checking the target, run the following from the archive directory.

```bash
(
  set -eu
  pg_restore --list database.dump > /dev/null
  PGSERVICE=st_recovery pg_restore -w --exit-on-error --single-transaction \
    --no-owner --no-privileges --dbname=st_recovery_candidate database.dump
  PGSERVICE=st_recovery psql -X -w -d st_recovery_candidate -v ON_ERROR_STOP=1 <<'SQL'
SELECT count(*) AS applied FROM "_prisma_migrations"
WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;
SELECT count(*) AS incomplete FROM "_prisma_migrations"
WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL;
SELECT count(*) AS users FROM users;
SELECT count(*) AS courses FROM courses;
SELECT count(*) AS enrollments FROM enrollments;
SQL
)
```

If any command fails, stop. Preserve sanitized diagnostics, resolve the cause
and retry with a fresh candidate. Never use a destructive clean against a
serving database.

## 5. Validate, switch and roll back

- Expect applied migrations above zero and incomplete migrations equal to
  zero. Compare migration history with the intended application release and
  counts with the recovery point. Check all seven tables listed in the
  [verification service](../src/modules/backups/db-backup-verification.service.ts).
- Reapply reviewed application grants because ownership and ACLs were skipped.
  Check a known course and enrollment using the application role. Keep
  outbound integrations disabled during rehearsal. Reconcile event checkpoints,
  queued jobs and external payments before resuming consumers.
- Obtain owner approval for the recovery point. Update the deployment's
  `DATABASE_URL`, restart connection pools and check read-only API responses
  while writes remain paused. Refresh caches and rebuild derived indexes.
- If checks fail before writes resume, revert the connection only if the
  original is safe. Otherwise remain in maintenance mode. After new writes,
  freeze again and reconcile the changes before any rollback.
- Resume writes and workers in stages. Monitor errors, queue lag and duplicate
  events. Record downtime, actual data loss and sign-off. Remove temporary
  copies according to retention policy.

## Selective recovery and rehearsal

Instructors and admins can request an authorized course export through
`POST /api/v1/backups/courses/:courseId/export`. For selective recovery,
use an admin token and validate the payload in isolation first.

| Action | Endpoint and outcome |
| --- | --- |
| Restore course content | POST /api/v1/backups/courses/restore with [courses](../src/modules/backups/dto/restore-course.dto.ts). Review overwrite settings. HTTP 202 means accepted. Check GET /api/v1/backups/courses/restore/jobs/:id. |
| Restore enrollments | POST /api/v1/backups/enrollments/restore with [enrollments and a conflict strategy](../src/modules/backups/dto/restore-enrollments.dto.ts). Review each failure and GET /api/v1/backups/enrollments/restore/reports/:id before retrying. |

For a drill, use a disposable source with synthetic records. Snapshot it,
restore to a separate candidate, compare counts and verify one known
relationship. A truncated copy must fail checksum validation before restore.
Record duration and evidence without credentials or row contents. Never switch
production traffic during a drill.

PostgreSQL references: [pg_dump](https://www.postgresql.org/docs/15/app-pgdump.html)
and [pg_restore](https://www.postgresql.org/docs/15/app-pgrestore.html).
