# Audit Logging

The backend uses the existing `AdminAuditLog` Prisma model for structured
administrative audit records. Audit records are immutable: the application
provides no update operation, and a scheduled daily purge removes records only
after `AUDIT_LOG_RETENTION_DAYS` (default: `90`).

## Event structure

Each record contains:

| Field | Purpose |
| --- | --- |
| `actorId` | User ID of the actor; for a system action, use a documented system/actor ID rather than an arbitrary name |
| `action` | Stable enum from `AuditAction` |
| `targetType` | Stable enum from `AuditTargetType` |
| `targetId` | ID of the affected resource |
| `outcome` | `SUCCESS`, `FAILURE`, or `DENIED` |
| `correlationId` | Request correlation ID, when available |
| `ipAddress` | Request source IP, when available |
| `metadata` | Redacted, structured contextual fields |
| `createdAt` | Server timestamp |

The HTTP logging middleware creates a correlation ID in `x-correlation-id`
automatically. `AuditLogService.createEntry()` uses the request-scoped ID and
also accepts an explicit `correlationId`.

## Audited actions

Use the audit log for:

- authentication successes and failures;
- authorization denials;
- user ban, suspension and role changes;
- course, KYC, dispute, refund, payout and coupon administration;
- abuse-report resolution;
- impersonation start/end;
- tag and manual administrative actions.

Failed administrative operations should use `outcome: FAILURE` or
`DENIED` with no secrets or private payloads in `metadata`.

## Usage

```ts
await auditLog.createEntry(actorId, {
  action: AuditAction.TAG_CREATED,
  targetType: AuditTargetType.TAG,
  targetId: tag.id,
  outcome: AuditOutcome.SUCCESS,
  metadata: { name: tag.name, label: tag.label },
});
```

## Sensitive data and log injection

`AuditLogService` recursively redacts keys matching passwords, secrets, tokens,
authorization/cookies, private keys, recovery codes, TOTP codes and signatures.
String values and IDs are control-character sanitized and length bounded.
Sensitive values must never be placed in `targetId`, `actorId`, or
`correlationId`.

The `/api/v1/audit-log` endpoints are restricted to administrators. Audit
entries can be searched through the existing JSON API or exported as CSV.

## Failure behaviour

Audit persistence failures must not expose application internals or block the
requested operation unnecessarily. `createEntry()` returns `null` after logging
a sanitized service failure event. Monitoring and database alerts should report
repeated `audit_record_failed` events.

## Retention

Set `AUDIT_LOG_RETENTION_DAYS` in the deployment environment. The scheduled
purge runs nightly and deletes entries older than the configured number of
days. Retention changes should follow the organization's compliance policy.
