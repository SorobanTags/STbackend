# Retries for external API calls (#248)

All outbound calls share `retry()` from `src/common/resilience/retry.ts`:

```ts
await retry(() => axios.post(url, body, { timeout: 5000 }), {
  label: 'cdn.purge', attempts: 3, baseDelayMs: 500, maxDelayMs: 4000, logger: this.logger,
});
```

- Exponential backoff with full jitter, `base * 2^(attempt-1)`, capped at `maxDelayMs`.
- `Retry-After` (seconds or an HTTP date) is honoured, still capped at `maxDelayMs`.
- `deadlineMs` stops before a wait would pass the overall budget.
- The last error is rethrown unchanged, so existing `catch` blocks and HTTP
  mapping keep working.
- `retryOn` decides what is retried. The default, `isTransientError`, matches:
  - 408, 425 and 429, plus 5xx except 501;
  - connection resets, refusals, timeouts and DNS failures;
  - undici, fetch and abort errors.

  It never retries other 4xx responses or programming errors.

## Where it's applied

| Call | Policy | Why |
| --- | --- | --- |
| Stellar RPC (`StellarService`) | 3 attempts, 0.5–2 s, retryable codes only | Reads are idempotent (see `STELLAR_ERRORS.md`). |
| CDN purge | 3 attempts, 0.5–4 s | Idempotent; a 4xx is not retried. |
| FCM push | 3 attempts, 0.5–10 s, 15 s deadline, honours `Retry-After` | FCM asks clients to back off on 429/5xx. |
| CAPTCHA verify | 2 attempts, only if the connection never opened or the provider answered 429/502/503/504 | Tokens are single-use: a timeout after sending may already have consumed it. |
| SMS (notifications and OTP) | 3 attempts, only if the connection never opened (`isConnectionNotEstablished`) | Sending isn't idempotent, so a blind retry could text the user twice. |

Not changed:

- MeiliSearch: `SearchService` already retries a failed connection every 30 s.
- S3 backup uploads: the AWS SDK v3 client retries by default (standard retry mode, 3 attempts).
- CDN `HEAD` probes: a failure already falls back to the origin.

When you add a new integration, pick `retryOn` by asking whether repeating the
call could cause a second side effect. If it could, use
`isConnectionNotEstablished`, or pass an idempotency key.
