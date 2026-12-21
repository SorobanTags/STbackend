# Referral Program

## Overview

Users can refer new users to the platform. Each referral is validated before a
referral record is created, and suspicious referrals are flagged for review
rather than silently accepted.

## Validation Rules

### Self-referral

A referral is rejected when the referrer and the referee are the same user
(`referrerUserId === refereeUserId`). The referral record is not created and the
request fails with a validation error.

### Duplicate-device abuse

Each referral submission includes a device fingerprint. When the referee's
device fingerprint matches the referrer's device fingerprint (or a fingerprint
already associated with a referral from the same referrer), the referral is
**not** rejected outright. Instead it is created with `suspicious: true` and a
`suspicionReason` of `duplicate_device` so it can be reviewed and excluded from
payouts.

## Referral Record Fields

| Field | Type | Description |
| --- | --- | --- |
| `referrerUserId` | string | User who owns the referral link. |
| `refereeUserId` | string | User being referred. |
| `deviceFingerprint` | string | Fingerprint captured at signup. |
| `suspicious` | boolean | `true` when abuse signals are detected. |
| `suspicionReason` | string \| null | `duplicate_device` when flagged. |

## Referral Statistics

Referrers can view aggregated statistics for their own referrals via
`GET /referrals/me/stats`. The endpoint is scoped to the authenticated user:
the referrer is always derived from the access token, so a caller can never
read another user's statistics.

Response shape:

| Field | Type | Description |
| --- | --- | --- |
| `invites` | number | Total referrals created by the current user. |
| `signups` | number | Referrals that completed signup (non-suspicious). |
| `earnedRewards` | number | Total rewards earned from the current user's referrals. |

The endpoint is documented in the OpenAPI/Swagger spec alongside the other
referral routes.

## Tests

Referral validation is covered by tests asserting that:

- A self-referral (same user ID) is rejected and no referral record is created.
- A referral whose device fingerprint matches the referrer's is created but
  flagged as suspicious with reason `duplicate_device`.
- A referral with a distinct user and device fingerprint is accepted and not
  flagged.
