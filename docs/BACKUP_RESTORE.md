# Backup and restore (#198)

What already existed: course export/versioning (`/backups/courses/...`), restore
from an uploaded payload (`POST /backups/courses/restore`), enrollment restore,
the nightly `pg_dump` to S3 and nightly restore verification into a scratch
database.

## Added

### Restore a stored course backup

Admins no longer need to download a backup and upload it again.

- `GET /backups/courses/export/:backupId/restore-preview` shows what a restore
  would do: module and lesson counts in the backup and the live course, lessons
  added/removed/kept, and the rows a restore over the existing course
  **deletes** (lesson progress, quiz questions, assignments and their
  submissions), with warnings.
- `POST /backups/courses/export/:backupId/restore` with body
  `{ dryRun?, scheduledFor?, snapshotCurrent? }`:
  - `dryRun: true` returns the preview and writes nothing;
  - otherwise, if the course exists, it first takes a fresh backup of it (the
    **pre-restore snapshot**, returned as `safetyBackup`) so the restore can be
    undone by restoring that snapshot. `snapshotCurrent: false` skips this;
  - then it runs (or schedules) the normal restore job with the stored payload.

Backups are checked first: they must be COMPLETED, use a supported
`formatVersion` (currently `1.0.0`), contain a course payload for the backup's
own course, and still pass `validateBackupAgainstSchema`.

### Database backups

- `POST /backups/database/run`: run a backup now (returns SKIPPED if one is
  running or `BACKUP_ENABLED` isn't `true`).
- `GET /backups/database/status`: whether a backup is running and the last result.
- `GET /backups/database/archives?limit=50`: stored `.dump` archives, newest
  first, with size and the date retention will delete them
  (`BACKUP_RETENTION_DAYS`).

All of these are admin only. Restoring a full database dump into production is
deliberately **not** an API action. Use `pg_restore` from an archive listed here
(the nightly verification already proves the latest one restores cleanly).
