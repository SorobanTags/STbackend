# Advanced analytics (#195)

Admin-only endpoints under `/analytics/insights`, computed from
`analytics_events`. Each one requires `from` and `to`, at most 90 days apart,
like the existing analytics reads.

| Endpoint | Returns |
|---|---|
| `GET /analytics/insights/timeseries?from&to&interval=hour\|day\|week&eventType=` | Events and unique users per bucket, empty buckets filled with 0. Weeks start on Monday (Postgres `date_trunc`). |
| `GET /analytics/insights/active-users?asOf=` | DAU, WAU, MAU over the 1/7/30 days ending at `asOf`, and stickiness (DAU ÷ MAU, %). |
| `GET /analytics/insights/funnel?from&to&steps=a,b,c&windowHours=168` | Ordered funnel over 2–6 event types: users who did step 1 in the range, then each later step after the previous one and within `windowHours` of step 1. Per step: users, conversion from start and from the previous step, drop-off. |
| `GET /analytics/insights/retention?from&to&cohortEvent=signup&returnEvent=page_view&periods=8` | Weekly cohorts by each user's first `cohortEvent`; for each cohort, the % who did `returnEvent` in week 0…N. Weeks that haven't happened yet are `null`. |
| `GET /analytics/insights/top-paths?from&to&limit=20` | Most viewed `page_view` paths with unique visitors (user, or session when anonymous). |

Funnels and retention only count events with a `userId`. All values are bound
SQL parameters; the only interpolated token is the `date_trunc` unit, which
comes from a fixed list.

## Fixes to the existing analytics service

`analytics.service.ts` on `main` did not compile, so `AnalyticsModule` (and the
app) couldn't start, and both analytics specs failed to load. The problems were
duplicate declarations, a half-merged `getVolumeByEventType`/`queryRawEvents`,
and the `boundedRange()` and `exportAnalyticsEventsCsv()` methods the controller
and specs call but that didn't exist. These are repaired with the behavior the
specs describe (required ≤ 90-day range, page size capped at 200). Batch
ingestion now records the caller's user id, IP and user agent, as single-event
ingestion already did.
