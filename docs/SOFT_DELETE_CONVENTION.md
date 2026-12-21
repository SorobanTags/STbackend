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

This convention applies only to the account deletion grace-period flow (request, cancel, purge). It does not change unrelated user features, auth flows, or existing soft-delete behavior.
