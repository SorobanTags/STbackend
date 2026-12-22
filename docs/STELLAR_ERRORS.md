# Stellar / Soroban integration errors (#247)

`StellarService` now throws a typed `StellarIntegrationError`
(`src/common/stellar/stellar-errors.ts`) instead of raw SDK or axios errors.
It no longer returns `null` or `false` when the chain could not be reached.

| `code` | Cause | Retried | HTTP via `toHttpException()` |
| --- | --- | --- | --- |
| `RPC_UNAVAILABLE` | network error, 5xx, socket reset | yes | 503 |
| `RPC_TIMEOUT` | request timed out | yes | 503 |
| `RATE_LIMITED` | 429 / rate limit | yes | 503 |
| `UNKNOWN` | unrecognised error | yes (the previous behaviour) | 502 |
| `LEDGER_OUT_OF_RANGE` | `startLedger` outside the RPC's retention window | no; the poller jumps forward | 502 |
| `CONTRACT_ERROR` | `Error(Contract, #N)`; `details.contractErrorCode = N` | no | 422 |
| `SIMULATION_FAILED` | simulation returned an error | no | 502 |
| `INVALID_REQUEST` | 4xx, malformed address or hash | no | 400 |
| `NOT_CONFIGURED` | Stellar config missing | no | 503 |

The error keeps the original RPC message, which the event poller parses for
ledger ranges. It also carries `operation`, `details.attempts`, `retryable`
and `cause`. The HTTP response body never includes the raw RPC message:

```json
{ "statusCode": 503, "message": "The Stellar network could not be reached; please try again shortly", "code": "RPC_UNAVAILABLE", "retryable": true }
```

## Behaviour changes for callers

- **`getTransactionStatus(hash)`** returns `{ status, successful }`, and
  `status` is `NOT_FOUND` when the network has never seen the transaction. It
  **throws** when the RPC is unreachable; before, it returned `null`.
  - Refunds: an RPC outage used to skip verification, so the refund was marked
    `PROCESSED` without any on-chain proof. It now returns 503 and leaves the
    refund untouched.
  - Invoices: an outage used to come back as "transaction not found". It now
    returns 503 with `retryable: true`.
- **`verifyCertificateOnChain` / `isEnrolledOnChain`** return `false` only for
  a definite answer: the contract said no or rejected the call, or the input is
  malformed. When the chain could not be asked, they throw.
  - Certificate verification maps that case to
    `{ status: 'CHAIN_UNAVAILABLE', retryable: true }`, so a valid certificate
    is no longer reported as `NOT_FOUND_ON_CHAIN` during an outage.

## Retries

`withRetry` uses the shared `retry()` helper (see `RETRY_POLICY.md`):

- 3 attempts with exponential backoff from 500 ms;
- only codes marked "Retried" above are retried;
- the final error is classified and logged with its code and attempt count.
