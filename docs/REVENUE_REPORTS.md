# Revenue reports

Issues #62 and #211. Code: `src/modules/reports/revenue-report.*`.

## Endpoints

| Method | Path | Role | Returns |
|---|---|---|---|
| GET | `/api/v1/reports/revenue` | ADMIN | Platform, per-instructor and per-course totals (JSON; `format=csv` adds a `csv` string) |
| GET | `/api/v1/reports/revenue/export` | ADMIN | Per-course report as a `text/csv` download |
| GET | `/api/v1/reports/revenue/me` | INSTRUCTOR | The caller's own courses only |
| GET | `/api/v1/reports/revenue/me/export` | INSTRUCTOR | The caller's report as a `text/csv` download |

### Query parameters

| Name | Notes |
|---|---|
| `startDate`, `endDate` | ISO dates, both or neither. `endDate` cannot be in the future. |
| `courseId` | One course. On `/me` it must be one of the caller's courses (404 otherwise). |
| `instructorId` | Admin only; ignored on `/me`. |
| `groupBy` | `day`, `week` (ISO week, starting Monday) or `month`, in UTC. Adds a sorted `series`. |
| `format` | `json` (default) or `csv`. |

## How the numbers are computed

- **Sales** are every enrollment whose `enrolledAt` is in the period, at
  `amountPaid`. The platform fee is `amountPaid × course.platformFeePercent`,
  rounded to the cent; the instructor gets the rest.
- **Refunds** are refunds with status `PROCESSED` whose `processedAt` is in the
  period, at `approvedAmount` (or `requestedAmount` when no partial amount was
  approved). They are booked in the period they were paid out, not the period of
  the original sale.
- `netRevenue = grossRevenue − refundedAmount`
- `instructorNetAfterRefunds = instructorNet − instructor share of the refunds`

All sums are done in integer cents, so a report of many small sales does not
drift (`0.1 + 0.2` problems).

> Before #211, enrollments with status `REFUNDED` were left out of the report
> entirely. That hid the kept part of partial refunds and made the totals depend
> on when the report was run. Totals for past periods can therefore differ from
> earlier exports.

## Response shape

Every bucket (`platformTotals`, each `byInstructor` / `byCourse` row and each
`series` entry) has:

`enrollmentCount, grossRevenue, platformFee, instructorNet, refundCount,
refundedAmount, netRevenue, instructorNetAfterRefunds`

`rows` is kept as an alias of `byCourse` for existing clients.

## CSV

Columns: `courseId, courseTitle, instructorName, instructorAddress,
enrollmentCount, grossRevenue, platformFee, instructorNet, refundCount,
refundedAmount, netRevenue, instructorNetAfterRefunds`.

Text cells starting with `=`, `+`, `-`, `@`, tab or CR are prefixed with `'` so
spreadsheets do not run course titles as formulas.
