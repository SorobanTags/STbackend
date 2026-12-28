# Soft Delete & Account Deletion Convention

## Soft delete
Records that support soft delete are marked with a `deletedAt` timestamp instead of being removed immediately. Queries should exclude rows where `deletedAt` is set unless explicitly requested.

## Account deletion grace period
Account deletion is a two-phase flow so users can change their mind:

1. **Request deletion** — the account is marked as pending deletion and a `deletionScheduledAt` timestamp is set to `now + ACCOUNT_DELETION_GRACE_PERIOD_HOURS`.
2. **Cancel deletion** — while the grace window is still active, the user can call the cancel endpoint to clear the pending deletion and restore normal access.
3. **Purge job** — a scheduled job hard-deletes accounts whose `deletionScheduledAt` has passed.

### Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `ACCOUNT_DELETION_GRACE_PERIOD_HOURS` | `72` | Hours between a deletion request and the hard-delete purge. |

### Endpoints

- `POST /account/deletion` — request account deletion (starts the grace window).
- `POST /account/deletion/cancel` — cancel a pending deletion while the grace window is active.

### Purge job

The purge job runs on a schedule and hard-deletes any account whose `deletionScheduledAt` is in the past. Accounts with an active (future) `deletionScheduledAt` are left untouched.

## Scope

`ACCOUNT_DELETION_GRACE_PERIOD_HOURS` | `72` | Hours between a deletion request and the hard-delete purge. |

### Endpoints

- `POST /account/deletion` — request account deletion (starts the grace window).
- `POST /account/deletion/cancel` — cancel a pending deletion while the grace window is active.

### Purge job

The purge job runs on a schedule and hard-deletes any account whose `deletionScheduledAt` is in the past. Accounts with an active (future) `deletionScheduledAt` are left untouched.

## Current status (#205)

| Model | Soft delete | Delete path | Restore path |
|---|---|---|---|
| `Course` | `deletedAt`, `deletedBy`, `@@index([deletedAt])` | `DELETE /courses/:id` (owner instructor: DRAFT/PENDING/ARCHIVED with no active enrollments; admin: any) | `POST /courses/:id/restore` (admin); `GET /courses/admin/deleted` lists them |
| `CourseReview` | `deletedAt`, `deletedBy`, `@@index([deletedAt])` | `DELETE /courses/:courseId/reviews/me`, `DELETE /courses/:courseId/reviews/:reviewId` (admin) | Writing a new review revives the student's row (the `(courseId, studentId)` unique key stays) |
| `Enrollment` | not yet | none: enrollments end through `status` (DROPPED, REFUNDED, …), never by deletion | — |

Read paths that hide soft-deleted rows: course catalog, detail, categories, checkout
breakdown, new enrollments, review listings, the course rating aggregate and the
instructor report rating averages. Soft-deleted courses are removed from the search
index and re-indexed on restore if they are still ACTIVE. Course ids are on-chain, so a
deleted course's id cannot be reused by `POST /courses`.

If a new model gains a restore path, add it to this list and make sure it satisfies
the convention above before shipping the restore logic.

This convention applies only to the account deletion grace-period flow (request, cancel, purge). It does not change unrelated user features, auth flows, or existing soft-delete behavior.


This convention applies only to the account deletion grace-period flow (request, cancel, purge). It does not change unrelated user features, auth flows, or existing soft-delete behavior.
