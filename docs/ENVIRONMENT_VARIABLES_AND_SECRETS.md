# Environment Variables and Secrets

The NestJS application loads `.env` through `@nestjs/config`. Copy
`.env.example` for local development and provide deployment values through the
platform's secret store or environment. Startup validation requires the values
marked **Required** below and rejects malformed values for fields registered in
`src/config/env.validation.ts`.

## Server and public URLs

| Variable | Required | Format / default | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | Optional | `development`, `test`, or `production`; default `development` | Runtime mode and logging defaults |
| `PORT` | Optional | Numeric port; default `3000` | HTTP listen port |
| `API_PREFIX` | Optional | Path segment; default `api/v1` | Global API prefix |
| `APP_BASE_URL` | Optional | Absolute URL; default `http://localhost:3000` | Server/public application base URL |
| `PUBLIC_API_URL` | Optional | Absolute URL | Canonical API URL in public links |
| `FRONTEND_URL` | Optional | Absolute URL | CORS/origin reference |
| `CORS_ORIGIN` | Optional | Absolute URL; default `http://localhost:3001` | Allowed browser origin |
| `PLATFORM_NAME` | Optional | String; default `SorobanLard` | Branding in certificates and TOTP issuer labels |
| `CERTIFICATE_SHARE_IMAGE_URL` | Optional | Absolute image URL | Default certificate share preview |

## Authentication and identity

| Variable | Required | Format / default | Purpose |
| --- | --- | --- | --- |
| `JWT_SECRET` | **Required** | String of at least 16 characters | Access-token signing secret |
| `JWT_EXPIRES_IN` | Optional | ms-style duration, e.g. `7d`; default `7d` | Access-token lifetime |
| `JWT_REFRESH_SECRET` | **Required** | String of at least 16 characters | Refresh-token signing secret |
| `JWT_REFRESH_EXPIRES_IN` | Optional | Duration, e.g. `30d`; default `30d` | Refresh-token lifetime |
| `GOOGLE_CLIENT_ID` | Optional | Google OAuth client ID | Google sign-in client |
| `GOOGLE_CLIENT_SECRET` | Optional | Secret token | Google sign-in client secret |
| `GOOGLE_CALLBACK_URL` | Optional | Absolute URL | Google OAuth callback |
| `CAPTCHA_SECRET_KEY` | **Required** | Provider server secret | CAPTCHA verification |
| `CAPTCHA_VERIFY_URL` | Optional | Absolute URL; provider siteverify endpoint | CAPTCHA verification endpoint |
| `CAPTCHA_TIMEOUT_MS` | Optional | Positive integer; default `5000` | CAPTCHA request timeout |
| `CAPTCHA_MAX_FAILURES` | Optional | Positive integer; default `5` | CAPTCHA failure threshold |
| `CAPTCHA_BLOCK_DURATION_SECONDS` | Optional | Positive integer; default `900` | CAPTCHA block duration |

Use a strong, unique value for every signing secret. The refresh secret should
be independent of the access secret.

## Database and Redis

| Variable | Required | Format / default | Purpose |
| --- | --- | --- | --- |
| `DATABASE_URL` | **Required** | PostgreSQL Prisma connection URL | Primary database |
| `PRISMA_CONNECTION_LIMIT` | Optional | Positive integer; default `10` | Per-process Prisma pool limit |
| `PRISMA_POOL_TIMEOUT_SECONDS` | Optional | Positive integer; default `10` | Pool wait timeout |
| `REDIS_URL` | Optional | `redis://` or `rediss://` URL | Redis; overrides host/port/password |
| `REDIS_HOST` | Optional | Hostname; default `localhost` | Redis host |
| `REDIS_PORT` | Optional | Numeric port; default `6379` | Redis port |
| `REDIS_PASSWORD` | Optional | Secret string | Redis authentication |
| `QUEUE_JOB_ATTEMPTS` | Optional | Positive integer; default `5` | BullMQ retry attempts |
| `QUEUE_RETRY_DELAY_MS` | Optional | Milliseconds; default `5000` | BullMQ retry delay |
| `CACHE_TTL_SECONDS` | Optional | Seconds; default `60` | Default cache lifetime |

For production, set `sslmode=require` or the provider-specific TLS parameters
in `DATABASE_URL` and `REDIS_URL`.

## Stellar and storage

| Variable | Required | Format / default | Purpose |
| --- | --- | --- | --- |
| `STELLAR_NETWORK` | Optional | `testnet`, `public`, or supported network name; default `testnet` | Stellar network |
| `STELLAR_RPC_URL` | **Required** | Absolute RPC URL | Soroban RPC endpoint |
| `STELLAR_HORIZON_URL` | **Required** | Absolute Horizon URL | Horizon API endpoint |
| `SOROBANLARD_CONTRACT_ID` | Optional | Deployed Stellar contract ID | Soroban contract |
| `USDC_TOKEN_ADDRESS` | Optional | Stellar contract address | USDC asset contract |
| `ADMIN_STELLAR_ADDRESS` | **Required** | 56-character Stellar public key beginning with `G` | Contract administrator |
| `TREASURY_STELLAR_ADDRESS` | **Required** | 56-character Stellar public key beginning with `G` | Fee treasury |
| `UPLOAD_DIR` | Optional | Filesystem path; default `./uploads` | Local upload storage |
| `MAX_FILE_SIZE_MB` | Optional | Positive integer MB; default `500` | Maximum upload size |
| `CERTIFICATE_PDF_DIR` | Optional | Filesystem path; default `./uploads/certificates` | Certificate worker output |

## CDN and S3

| Variable | Required | Format / default | Purpose |
| --- | --- | --- | --- |
| `CDN_BASE_URL` | Optional | Absolute URL | Media CDN base |
| `CDN_ORIGIN_BASE_URL` | Optional | Absolute URL | Origin used to construct CDN links |
| `CDN_SIGNING_SECRET` | Optional | Random secret of at least 32 characters in production | CDN signed URL secret |
| `CDN_SIGNED_URL_TTL_SECONDS` | Optional | Positive integer; default `3600` | Signed URL lifetime |
| `CDN_PURGE_URL` | Optional | Absolute purge endpoint | Cache invalidation |
| `CDN_PURGE_TOKEN` | Optional | Bearer secret | CDN purge authorization |
| `S3_REGION` | Optional | Provider region | S3-compatible region |
| `S3_BUCKET` | Optional | Bucket name | S3-compatible bucket |
| `S3_ACCESS_KEY_ID` | Optional | Access key ID | S3 credential |
| `S3_SECRET_ACCESS_KEY` | Optional | Secret access key | S3 credential |
| `S3_ENDPOINT` | Optional | Absolute S3-compatible endpoint | Custom provider endpoint |
| `S3_PUBLIC_BASE_URL` | Optional | Absolute public object URL | Public object base |

## Email, SMS and push

| Variable | Required | Format / default | Purpose |
| --- | --- | --- | --- |
| `SMTP_HOST` | **Required** | SMTP hostname | Email transport |
| `SMTP_PORT` | **Required** | Numeric port, normally `587` or `465` | Email transport |
| `SMTP_USER` | **Required** | SMTP account username | Email authentication |
| `SMTP_PASS` | **Required** | SMTP password/API key | Email authentication secret |
| `EMAIL_FROM` | **Required** | Valid sender email | From address |
| `AFRICASTALKING_USERNAME` | Optional | Username; default `sandbox` locally | SMS provider account |
| `AFRICASTALKING_API_KEY` | Optional | Provider secret | SMS provider credential |
| `AFRICASTALKING_SENDER_ID` | Optional | Approved sender name; default `SorobanLard` | SMS sender |
| `SMS_CALLBACK_SECRET` | Optional | Shared callback secret | SMS callback HMAC verification |
| `FIREBASE_SERVER_KEY` | Optional | Firebase legacy server key | Firebase/FCM push credential |
| `FIREBASE_FCM_URL` | Optional | Absolute FCM endpoint | Push HTTP endpoint |

## Logging and monitoring

| Variable | Required | Format / default | Purpose |
| --- | --- | --- | --- |
| `LOG_LEVEL` | Optional | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent` | Pino log level |
| `SENTRY_DSN` | Optional | Sentry DSN URL; empty disables | Error reporting |
| `SENTRY_ENVIRONMENT` | Optional | Environment name | Sentry environment |
| `SENTRY_RELEASE` | Optional | Release/commit identifier | Sentry release |
| `AUDIT_LOG_RETENTION_DAYS` | Optional | Positive integer; default `90` | Admin audit-log retention |

## Search, rate limits and queues

| Variable | Required | Format / default | Purpose |
| --- | --- | --- | --- |
| `MEILISEARCH_HOST` | Optional | Absolute URL; default implementation-specific | Full-text search |
| `MEILISEARCH_API_KEY` | Optional | Search master/search API key | Meilisearch authentication |
| `THROTTLE_TTL` | Optional | Seconds; default `60` | Global Throttler window |
| `THROTTLE_LIMIT` | Optional | Positive integer; default `100` | Global Throttler limit |
| `RATE_LIMIT_WINDOW_MS` | Optional | Milliseconds; default `60000` | Per-IP window |
| `RATE_LIMIT_STANDARD_MAX` | Optional | Positive integer; default `100` | Standard route limit |
| `RATE_LIMIT_SENSITIVE_MAX` | Optional | Positive integer; default `10` | Sensitive route limit |
| `RATE_LIMIT_EXEMPT_IPS` | Optional | Comma-separated IP list | Trusted IP bypass list |
| `RATE_LIMIT_MAX_BUCKETS` | Optional | Positive integer; default `10000` | Maximum in-memory IP bucket count |
| `ROLE_THROTTLE_WINDOW_MS` | Optional | Milliseconds; default `60000` | Role limit window |
| `ROLE_THROTTLE_ANON_LIMIT` | Optional | Positive integer; default `20` | Anonymous role limit |
| `ROLE_THROTTLE_STUDENT_LIMIT` | Optional | Positive integer; default `60` | Student role limit |
| `ROLE_THROTTLE_INSTRUCTOR_LIMIT` | Optional | Positive integer; default `120` | Instructor role limit |
| `ROLE_THROTTLE_ADMIN_LIMIT` | Optional | Positive integer; default `300` | Admin role limit |

## Event polling, backups and audit

| Variable | Required | Format / default | Purpose |
| --- | --- | --- | --- |
| `EVENT_POLLING_INTERVAL_MS` | Optional | Positive milliseconds; default `5000` | Stellar event poll interval |
| `BACKUP_ENABLED` | Optional | `true` or `false`; default `false` | Enable nightly database backup |
| `BACKUP_S3_BUCKET` | Optional | S3 bucket name | Backup destination |
| `BACKUP_S3_PREFIX` | Optional | Object-key prefix; default `database-backups` | Backup object prefix |
| `BACKUP_RETENTION_DAYS` | Optional | Positive integer; default `30` | Backup retention |
| `BACKUP_S3_ENDPOINT` | Optional | Absolute S3-compatible endpoint | Custom backup endpoint |
| `BACKUP_VERIFY_ENABLED` | Optional | `true` or `false`; default `false` | Enable restore verification |
| `BACKUP_VERIFY_DATABASE_URL` | Optional | Disposable PostgreSQL URL | Verification database; public schema is dropped |
| `AWS_REGION` | Optional | AWS region; default `us-east-1` | S3 SDK region |

## Virus scanning

| Variable | Required | Format / default | Purpose |
| --- | --- | --- | --- |
| `VIRUS_SCAN_ENABLED` | Optional | Boolean; default `true` | Enable ClamAV upload scanning |
| `CLAMD_HOST` | Optional | Hostname; default `127.0.0.1` | ClamAV daemon host |
| `CLAMD_PORT` | Optional | Numeric port; default `3310` | ClamAV daemon port |
| `CLAMD_TIMEOUT` | Optional | Milliseconds; default `5000` | ClamAV request timeout |
| `VIRUS_SCAN_MAX_RETRIES` | Optional | Positive integer; default `3` | Virus-scan retry count |

## Fraud and referral configuration

| Variable | Required | Format / default | Purpose |
| --- | --- | --- | --- |
| `FRAUD_WINDOW_HOURS` | Optional | Hours; default `1` | Rapid-repeat window |
| `FRAUD_MAX_ENROLLMENTS_PER_WINDOW` | Optional | Count; default `3` | Rapid-repeat threshold |
| `FRAUD_MAX_DAILY_ENROLLMENTS` | Optional | Count; default `10` | Daily volume threshold |
| `FRAUD_MAX_ACTIVE_ENROLLMENTS` | Optional | Count; default `20` | Active enrollment threshold |
| `FRAUD_HIGH_AMOUNT_THRESHOLD_USDC` | Optional | USDC amount; default `500` | High amount threshold |
| `FRAUD_HIGH_RISK_SCORE_THRESHOLD` | Optional | Score; default `70` | Flag threshold |
| `FRAUD_CRITICAL_SCORE_THRESHOLD` | Optional | Score; default `90` | Block threshold |
| `REFERRAL_REFERRER_DISCOUNT_PERCENT` | Optional | Percentage; default `10` | Referrer discount |
| `REFERRAL_REFEREE_DISCOUNT_PERCENT` | Optional | Percentage; default `10` | Referee discount |
| `REFERRAL_REWARD_EXPIRY_DAYS` | Optional | Days; default `90` | Reward expiry |
| `REFERRAL_MAX_REWARDS_PER_REFERRER` | Optional | Count; default `50` | Per-referrer reward limit |

## Webhooks

| Variable | Required | Format / default | Purpose |
| --- | --- | --- | --- |
| `WEBHOOK_SECRET` | Conditional | Shared HMAC-SHA256 secret | Default inbound signature secret |
| `WEBHOOK_SECRET_STRIPE` | Optional | HMAC secret | Stripe provider override |
| `WEBHOOK_SECRET_AFRICASTALKING` | Optional | HMAC secret | Africa's Talking provider override |
| `WEBHOOK_SECRET_GITHUB` | Optional | HMAC secret | GitHub provider override |
| Other `WEBHOOK_SECRET_<PROVIDER>` | Optional | HMAC secret | Dynamically discovered provider override |

## Environment setup

### Development

```bash
cp .env.example .env
npm install
npx prisma migrate dev
npm run start:dev
```

Use local-only database, Redis and Meilisearch values. Keep `NODE_ENV=development`
and `LOG_LEVEL=debug`. Placeholder SMTP, SMS and payment secrets may remain
disabled where the relevant integration is not exercised.

### Testing

Set `NODE_ENV=test` and use disposable PostgreSQL/Redis services. Do not copy
production credentials into test configuration. In CI, inject required values
through the CI secret store and use a test-specific `DATABASE_URL`.

### Production

Set `NODE_ENV=production`, use strong unique secrets, restrict network access,
and inject configuration at runtime through the deployment platform. Do not
copy `.env` into container images or repository directories.

## Secret management

- Store database passwords, JWT keys, OAuth credentials, SMTP passwords,
  webhook secrets, S3 credentials, CDN purge tokens and SMS/push API keys as
  secrets, not as ordinary build configuration.
- Prefer separate credentials per environment and per service.
- Restrict secret access to the smallest required role and enable audit/history
  in the secret provider.
- Never place real credentials in `.env.example`, documentation, test fixtures,
  logs or source code.
- Never commit `.env`, `.env.local`, dumps, private keys or PEM/certificate
  files to Git.

## Secret rotation

1. Create a replacement secret in the provider.
2. Deploy the replacement without removing the old secret if the application
   supports dual-secret verification.
3. Verify new traffic and integrations.
4. Disable or revoke the old secret.
5. Revoke sessions or refresh tokens if a JWT signing secret is changed.
6. Rotate database credentials through the provider, update the application,
   verify connections, and remove the old database role/key.

For webhook secrets, coordinate provider configuration and application
deployment to avoid rejecting valid callbacks. For CDN signing secrets, allow
for the existing signed-URL lifetime during rotation.
