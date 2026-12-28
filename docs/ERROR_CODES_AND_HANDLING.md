# Error Codes and Handling

The backend uses the global `HttpExceptionFilter` registered in `src/main.ts`.
It preserves NestJS/HTTP exception fields, adds the effective HTTP status,
request path and timestamp, and replaces unrecognized failures with a generic
`500 Internal server error` response.

## Standard response format

```json
{
  "statusCode": 404,
  "message": "Course not found",
  "path": "/api/v1/courses/missing-id",
  "timestamp": "2026-12-22T23:09:41.871Z"
}
```

Validation failures may use `message` as an array:

```json
{
  "statusCode": 400,
  "message": ["discountValue must be a positive number", "code must match ..."],
  "error": "Bad Request",
  "path": "/api/v1/coupons",
  "timestamp": "2026-12-22T23:09:41.871Z"
}
```

Application exceptions may preserve additional fields. For example, an
enrollment blocked by fraud can return:

```json
{
  "statusCode": 423,
  "error": "Enrollment Locked",
  "message": "Your enrollment has been flagged and placed on hold pending a fraud review. Please contact support if you believe this is an error.",
  "riskScore": 95,
  "reasons": ["CRITICAL_SCORE_THRESHOLD"],
  "flagId": "flag-123",
  "path": "/api/v1/enrollments",
  "timestamp": "2026-12-22T23:09:41.871Z"
}
```

Prerequisite failures can similarly include `missingPrerequisites`.

## HTTP status meanings

| Status | Meaning | Typical scenario |
| --- | --- | --- |
| `400 Bad Request` | Request or referenced state is invalid | Validation failure, bad foreign key, invalid coupon |
| `401 Unauthorized` | Authentication is missing or invalid | Missing/expired/revoked JWT, invalid nonce/signature, missing 2FA |
| `403 Forbidden` | Authenticated actor cannot perform the action | Wrong role, course ownership, prerequisites |
| `404 Not Found` | Resource does not exist or is hidden | Unknown course, user or enrollment |
| `409 Conflict` | State conflicts with the requested operation | Duplicate unique value or already-enrolled record |
| `423 Locked` | The resource/action is held for review or policy | Fraud-blocked enrollment or prohibited state |
| `429 Too Many Requests` | Rate or abuse threshold exceeded | IP/rate limit or OTP request limit |
| `500 Internal Server Error` | Unexpected server failure | Unmapped application or Prisma failure |
| `503 Service Unavailable` | Readiness dependency is unavailable | Database, Redis or Meilisearch health failure |

The health endpoint uses Nest Terminus' `503` response shape rather than the
general exception format.

## Existing Prisma translations

| Prisma code | HTTP status | Response message |
| --- | --- | --- |
| `P2002` | `409` | `A record with this value already exists` |
| `P2025` | `404` | `The requested record was not found` |
| `P2003` | `400` | `The request references a related record that does not exist` |
| Unmapped known code | `500` | `Internal server error` |

The filter intentionally does not expose Prisma stack traces or internal
error text in mapped responses. Other Prisma codes can be translated in
application services where the domain mapping is known; an unmapped code remains
generic and is reported to Sentry.

## Existing custom response fields

There is no repository-wide custom error-code enum. Some endpoints preserve
domain fields and labels instead:

- `Prerequisites Not Met` and `missingPrerequisites` for `403`;
- `Enrollment Locked`, `riskScore`, `reasons` and `flagId` for `423`;
- `Too Many Requests`, `retryAfterSeconds` and `Retry-After` headers for `429`;
- optional `code` fields in application-defined `HttpException` bodies.

Clients should treat `statusCode` and `message` as the stable baseline and only
switch behavior on documented domain fields or a documented HTTP status.

## Client handling strategies

### Validation and bad requests (`400`)

Read `message` as a string or array and attach field-level guidance. Do not
blindly retry unchanged input.

### Authentication (`401`)

Clear expired or revoked access state and attempt refresh using the refresh
token once. If refresh fails, require login again. Do not log or retry with
password, OTP or signed-nonce secrets.

### Authorization and prerequisites (`403`)

Do not retry with the same actor/role. Display the platform's authorization or
prerequisite message and route the user to the required role/action.

### Not found and conflicts (`404`, `409`)

For `404`, update the UI or navigate safely. For `409`, re-read state or ask
the user to resolve the duplicate. Retrying is appropriate only after state
changes.

### Locked resources (`423`)

Do not retry continuously. Display review/support information and offer manual
retry only after the underlying hold is resolved.

### Rate limits (`429`)

Honor `retryAfterSeconds` or the `Retry-After` response header. Use exponential
backoff and jitter for automated callers. OTP-specific throttling uses the
`429` response and a server-calculated retry period.

### Internal and unavailable failures (`500`, `503`)

Retry only for idempotent operations, with bounded exponential backoff and
jitter. After a configured retry budget, surface a generic failure and keep
the correlation ID for support. Never expose stack traces or internal URLs.

## Retryability summary

| Failure | Retry unchanged? | Guidance |
| --- | --- | --- |
| `400`, `401`, `403`, `404`, `409`, `423` | Generally no | Fix input/auth/state first |
| `429` | Yes, after delay | Respect retry headers/backoff |
| `500` | Only if idempotent | Bounded retries; surface generic error |
| `502/504` from gateway or network | Yes | Bounded retries; health/service recovery |
| `503` | Yes, for safe reads | Back off and verify dependency recovery |
| Network timeout before response | Only if idempotent | Use an idempotency key if the API provides one |

## Developer conventions for new errors

- Throw a specific Nest `HttpException` subclass for expected `4xx` conditions;
  use the global filter for unexpected failures.
- Preserve backward compatibility: do not change an existing status or
  `message` without a deprecation/versioning review.
- Add a stable machine-readable `code` only when clients need to branch, and
  define it beside the service/domain exception.
- Use uppercase, dot-free identifiers for new application codes, such as
  `COURSE_NOT_ENROLLABLE`, and keep the name stable across releases.
- Never place passwords, API keys, tokens, OTP/TOTP values, private keys,
  database credentials or stack traces in a client response.
- Include `message`, `statusCode`, `path` and `timestamp` through the global
  filter automatically; do not duplicate or override them inconsistently.
- Map only well-understood Prisma known request codes. For unmapped database
  failures, return the generic `500` response and log/report internally.
- For rate limits, include `retryAfterSeconds` and set `Retry-After` when
  available.
- Add focused tests for status, response shape and mapped Prisma behavior.
