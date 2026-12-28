# Certificate Issuance & Verification API

## Public certificate verification

Third parties can verify a certificate by its id without authenticating.

### `GET /certificates/verify/:id`

- **Authentication:** none (public endpoint)
- **Rate limiting:** throttled per client IP using the same throttling configuration as other public endpoints (see `AuthSensitiveThrottle` / global throttler settings). Exceeding the limit returns `429 Too Many Requests`.

#### Path parameters

| Name | Type   | Description                |
| ---- | ------ | -------------------------- |
| `id` | string | The certificate identifier |

#### Response `200 OK`

Returns only safe, non-private certificate data:

```json
{
  "id": "cert_123",
  "status": "VALID",
  "issuedAt": "2026-01-15T10:00:00.000Z",
  "expiresAt": "2027-01-15T10:00:00.000Z",
  "revokedAt": null,
  "recipientName": "Jane Doe",
  "courseTitle": "Intro to Backend Engineering"
}
```

`status` is one of `VALID`, `EXPIRED`, or `REVOKED`.

#### Response `404 Not Found`

Returned when no certificate exists for the given id. The response does not distinguish between unknown ids and ids the caller is not allowed to see.

#### Response `429 Too Many Requests`

Returned when the per-IP rate limit for this endpoint is exceeded.

### Privacy guarantees

The public verification response never includes:

- user emails or other contact details
- internal user, enrollment, or organization ids
- fraud, payout, or payment internals
- any other private account data

Only the certificate id, validity/revocation status, relevant timestamps, and minimal public metadata (recipient display name and course title) are exposed.
