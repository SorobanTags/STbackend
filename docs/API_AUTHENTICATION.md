# API authentication

Use the server origin plus `API_PREFIX` (default `http://localhost:3000/api/v1`
locally). All paths below are relative to that base. Use HTTPS outside local
development. Examples use placeholders. Never send a Stellar secret seed to
the server or paste credentials into logs, tickets or source control.

## Sign in with Stellar

1. Complete the configured CAPTCHA in the client. Request a challenge for the
   public key of the selected wallet. Prefer the header to avoid URL logging.
   The controller also accepts `captchaToken` in the query. Send only one.

   ```http
   GET /api/v1/auth/nonce?address=<G_PUBLIC_KEY> HTTP/1.1
   Host: localhost:3000
   x-captcha-token: <CAPTCHA_RESPONSE>
   ```

2. Read `data.nonce` and check that `data.address` matches the selected account.
   Ask the user to sign the exact UTF-8 bytes of the nonce locally with
   Ed25519. Base64-encode the raw 64-byte signature once. A wallet method
   that adds a prefix or signs transaction XDR produces different bytes.
   Keep the nonce unchanged, including punctuation and case.
3. Send JSON with `Content-Type: application/json` to `POST /auth/login`.

   ```json
   {
     "stellarAddress": "<G_PUBLIC_KEY>",
     "signedNonce": "<EXACT_NONCE_TEXT>",
     "signature": "<BASE64_SIGNATURE>"
   }
   ```

   For first registration, `role` defaults to `STUDENT`. Request `INSTRUCTOR`
   where appropriate. Existing roles are unchanged. An optional `referralCode`
   applies on registration only. Where two-factor verification is enabled,
   include `totpCode` as a string with the current code or a recovery code.
   The service dependency is optional. Confirm deployment wiring before
   relying on this control.

4. On HTTP 200, read the following fields from the standard response
   (abbreviated). Do not log the full user object.

   ```json
   {
     "success": true,
     "data": {
       "accessToken": "<ACCESS_JWT>",
       "refreshToken": "<REFRESH_JWT>",
       "user": { "role": "STUDENT" }
     },
     "timestamp": "<ISO_TIMESTAMP>"
   }
   ```

The nonce lasts five minutes and is single-use. Requesting another for the same
address replaces it. A mismatch, bad signature or failed second factor can
consume the challenge. Start again with a fresh CAPTCHA and nonce. Nonces are
in process memory. Route both steps to the same instance and restart the flow
after a server restart.

## Use and renew a session

Send only the access token on protected requests. For example, list your sessions.

```http
GET /api/v1/auth/sessions HTTP/1.1
Host: localhost:3000
Authorization: Bearer <ACCESS_JWT>
```

When the access token expires, send `POST /auth/refresh` as JSON.

```json
{ "refreshToken": "<CURRENT_REFRESH_JWT>" }
```

Replace both credentials together from `data.accessToken` and
`data.refreshToken`. Serialize concurrent refresh attempts. Reusing an old
token can revoke the token family. If the response is lost or refresh is
rejected, sign in again. Retry a prior write only after checking its outcome.

Use `DELETE /auth/sessions/:id` for an owned session or
`POST /auth/sessions/revoke-all` for all **other** sessions. On logout, clear
both tokens in the client. Treat session revocation and refresh-token family
revocation as separate controls. Keep tokens out of URLs and persistent
browser storage. Use protected platform storage if persistence is required.

Google-enabled deployments also support browser sign-in at `GET /auth/google`
with callback `GET /auth/google/callback`, or `POST /auth/google/token` with
a JSON `idToken`. Use the returned application access token on protected routes.

## Operator settings and troubleshooting

Configure distinct server-side `JWT_SECRET` and `JWT_REFRESH_SECRET` values
through your secret manager. Check `JWT_EXPIRES_IN` and
`JWT_REFRESH_EXPIRES_IN` (defaults 7d and 30d). Configure `CAPTCHA_SECRET_KEY`
and `CAPTCHA_VERIFY_URL` for the same provider as the client. See
[environment settings](../.env.example).

| HTTP result | Next step |
| --- | --- |
| 400 | Check the CAPTCHA header and request fields. |
| 401 | Check the challenge, signature, second factor or access token. Restart login if refresh fails. |
| 403 | Check role, account restrictions and resource ownership. Refreshing cannot grant privileges. |
| 429 | Pause requests. Nonce and login limits are 10 and 5 per minute per IP respectively. Global throttles and CAPTCHA blocks may also apply. |
| 503 | Check CAPTCHA provider configuration and availability before retrying. |

## Acceptance checks

With a disposable development account, confirm login and session listing
succeed. Repeat the same login and expect 401. Rotate once, check the new
access token, then try the refresh token as a bearer credential and expect
401. Test refresh reuse only in an isolated session because it can invalidate
the family. Record status codes only.

See the [controller](../src/modules/auth/auth.controller.ts),
[nonce verification](../src/modules/auth/auth.service.ts) and
[rotation service](../src/modules/auth/refresh-token.service.ts).
