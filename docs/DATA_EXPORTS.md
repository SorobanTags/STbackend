# Admin data exports

Issue #204. Code: `src/modules/admin/admin-export.*`.
(For a user's own GDPR export see `/privacy/data-exports`.)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/admin/exports` | Datasets, their columns, date field and status field |
| GET | `/api/v1/admin/exports/:entity` | Download a dataset |

`entity`: `users`, `courses`, `enrollments`, `payouts`, `certificates`, `refunds`.

## Query parameters

| Name | Notes |
|---|---|
| `format` | `csv` (default) or `json` |
| `from`, `to` | ISO dates, inclusive, on the dataset's date field (`createdAt`, `enrolledAt` for enrollments, `issuedAt` for certificates) |
| `status` | Status filter (`role` for users). Case-insensitive; checked against the allowed values |

## Behaviour

- **Allowlisted columns only.** Each dataset lists its columns explicitly, so
  secrets such as 2FA secrets never appear in an export, and new schema columns
  are not exported until someone adds them on purpose.
- **Streamed.** Rows are read 1,000 at a time in id order and written straight
  to the response, so memory stays flat.
- **Capped at 100,000 rows.** Response headers say how many matched:
  `X-Export-Matched` and `X-Export-Truncated: true|false`. Narrow the date range
  to get the rest.
- **Spreadsheet-safe CSV.** Text starting with `=`, `+`, `-`, `@`, tab or CR is
  prefixed with `'`.
- Amounts are numbers in USDC; dates are ISO-8601 UTC.
- Each export is logged with the admin id, dataset, row count and filters.
