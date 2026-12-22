# Video transcoding

Issue #208. Code: `src/modules/uploads/video-transcode.*`,
`external-transcode.client.ts`.

Uploaded videos are transcoded to 1080p, 720p and 480p MP4 (H.264/AAC,
`+faststart`). The job is queued on the BullMQ `video-transcode` queue and its
state is stored in the `video_transcodes` table, so status and outputs survive
Redis job eviction and restarts.

## Providers

`TRANSCODE_PROVIDER` picks who does the work:

| Value | Behaviour |
|---|---|
| `ffmpeg` (default) | The local worker runs ffmpeg and writes outputs under `UPLOAD_DIR/<subfolder>/transcoded/`, served through the CDN. |
| `external` | The worker submits the job to an HTTP transcoding service and the service reports back by webhook. |

### External service contract

Submit (done by the worker, retried with backoff on failure):

```
POST {TRANSCODE_SERVICE_URL}/jobs
Authorization: Bearer {TRANSCODE_SERVICE_API_KEY}

{ "sourceUrl": "<absolute origin URL of the upload>",
  "presets": [{ "name": "1080p", "size": "1920x1080", "videoBitrate": "4000k" }, ...],
  "callbackUrl": "{TRANSCODE_CALLBACK_BASE_URL}/webhooks/transcode",
  "metadata": { "videoId": "..." } }

→ 2xx { "id": "<provider job id>" }
```

Callback:

```
POST /api/v1/webhooks/transcode
X-Webhook-Signature: sha256=<HMAC-SHA256 of the raw body with WEBHOOK_SECRET_TRANSCODE>

{ "jobId": "<provider job id>",
  "status": "processing" | "completed" | "failed",
  "progress": 0-100,
  "outputs": [{ "name": "720p", "url": "https://..." }],
  "error": "..." }
```

- The signature is checked by `WebhookSignatureMiddleware` like every other
  `/webhooks/*` route.
- Unknown `jobId` → 404. `completed` without `outputs` → 400.
- Callbacks for a job that is already `READY` or `FAILED` are acknowledged and
  ignored, so provider retries are safe.
- Absolute output URLs are stored as given; relative paths go through the CDN.

## Status

`GET /api/v1/videos/:videoId/transcode` (ADMIN or INSTRUCTOR):

```json
{ "videoId": "...", "provider": "ffmpeg", "status": "PROCESSING",
  "progress": 42, "variants": null, "failureReason": null,
  "completedAt": null, "updatedAt": "..." }
```

`status` is `QUEUED` → `PROCESSING` → `READY` | `FAILED`. When `READY`,
`variants` maps each preset to its URLs (`url`, plus `cdnUrl` / `originUrl` /
`fallbackUrl` for CDN-served files).

## Failures and retries

Jobs get 3 attempts with exponential backoff (30 s base). A video is only marked
`FAILED` once the last attempt fails; earlier failures are logged as warnings.
Before #208 the failure handler had no `@OnWorkerEvent('failed')` and never ran,
so failed videos stayed "processing" forever.

Uploading the same `videoId` again resets its record and starts a new transcode.

## Configuration

See `.env.example`: `TRANSCODE_PROVIDER`, `TRANSCODE_SERVICE_URL`,
`TRANSCODE_SERVICE_API_KEY`, `TRANSCODE_CALLBACK_BASE_URL`,
`WEBHOOK_SECRET_TRANSCODE`.
