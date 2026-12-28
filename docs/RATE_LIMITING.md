# Rate Limiting

Requests pass through three independent limiters. Each returns `429 Too Many Requests` with a
`Retry-After` header and `X-RateLimit-*` headers when its budget is exhausted.

| Layer | Code | Scope | Applies to | Defaults |
|---|---|---|---|---|
| Global per-IP middleware (#71) | `RateLimitMiddleware` | IP, `standard` or `sensitive` bucket | Every route except `/api/v1/health`, `/docs`, exempt IPs | 100 / min, 10 / min for `/api/v1/auth*` |
| Role throttler (#72) | `RoleThrottlerGuard` (global `APP_GUARD`) | Authenticated user id, or IP for anonymous | Every route | anon 20, student 60, instructor 120, admin 300 per min |
| **Public endpoint limiter (#183)** | `PublicRateLimitGuard` + `@PublicRateLimit()` | **IP and route** | Public (no JWT) endpoints it is applied to | 30 / min per route |

A request must satisfy all layers that apply to it, so the tightest budget wins. The public limiter exists
because unauthenticated endpoints (certificate verification, catalog browsing, search, leaderboard) are the
easiest to scrape or hammer and deserve a per-route budget instead of one shared per-IP budget.

## Public endpoints covered

| Endpoint | Limit per IP per window |
|---|---|
| `GET /courses/search/autocomplete` | 60 |
| `GET /certificates/verify/:id` | 20 |
| `GET /certificates/:id` | 20 |
| `GET /courses`, `GET /courses/categories`, `GET /courses/:id` | `PUBLIC_RATE_LIMIT_MAX` (30) |
| `GET /gamification/leaderboard` | `PUBLIC_RATE_LIMIT_MAX` (30) |

Counters are tracked **per route** (`<Controller>.<handler>`) and per client IP; routes that should share a budget can
use the same `name`.

## Using it on a new public endpoint

```ts
import { PublicRateLimit } from '../../common/decorators/public-rate-limit.decorator';

@Get('verify/:id')
@PublicRateLimit({ limit: 20 })            // optional: limit, windowMs, name
verify(@Param('id') id: string) { ... }
```

The decorator registers `PublicRateLimitGuard` for that handler (or controller). Guards run before interceptors,
so cached responses (`HttpCacheInterceptor`) are still rate limited.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `PUBLIC_RATE_LIMIT_ENABLED` | `true` | Only the exact value `false` disables the limiter; any other value keeps it on |
| `PUBLIC_RATE_LIMIT_WINDOW_MS` | `60000` | Window length |
| `PUBLIC_RATE_LIMIT_MAX` | `30` | Default requests per window for a route |
| `PUBLIC_RATE_LIMIT_MAX_BUCKETS` | `10000` | Cap on tracked (route, IP) counters; expired entries are dropped first, then the oldest |

Invalid values (non-numeric, zero, negative) fall back to the defaults instead of disabling protection, and the
env validator rejects them at startup (`src/config/env.validation.ts`). Related existing settings: `RATE_LIMIT_*`,
`ROLE_THROTTLE_*`, `THROTTLE_*` (`.env.example`).

## Responses

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 37
X-RateLimit-Limit: 20
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 1767225600

{ "success": false, "statusCode": 429, "error": "Too Many Requests",
  "message": "Too many requests to this public endpoint. Please try again later.", "retryAfterSeconds": 37 }
```

Successful responses also carry `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`.
Clients should honor `Retry-After` and back off.

## Limitations and operations

- **Per process, in memory.** With N replicas the effective limit is up to N times the configured value, and counters
  reset on restart. Use sticky routing or move to a shared store (Redis) if strict global limits are needed.
- **Client IP.** The limiter uses `req.ip`. Behind a proxy configure Express `trust proxy`, otherwise all clients share
  one bucket ([DEPLOYMENT.md](DEPLOYMENT.md#3-reverse-proxy-and-client-ips)).
- **Logging.** Rejections are logged at `warn` (`Public rate limit exceeded: route=... ip=... n/limit`).
- **Tuning.** Raise `PUBLIC_RATE_LIMIT_MAX` or a per-route `limit` for legitimate heavy clients; keep
  certificate verification low because it is cheap to enumerate.
- **Tests.** `src/common/guards/public-rate-limit.guard.spec.ts` (limit enforcement, per-IP and per-route isolation,
  window reset, disable switch, invalid config, bounded memory) and `src/config/env.validation.spec.ts`.
