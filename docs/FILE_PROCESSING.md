# File processing queue (#207)

Uploads that need scanning or inspection are processed in the background instead of
inside the HTTP request.

## Flow

1. `POST /uploads/files` (multipart `file`, plus `folder` = `resources` | `thumbnails` |
   `avatars` | `attachments`) checks the folder, size (`MAX_FILE_SIZE_MB`, default 25) and
   that the MIME type and extension agree. It writes the file to
   `UPLOAD_DIR/.pending/` (not served), creates an `uploaded_files` row in `PENDING` and
   enqueues a `process-file` job on the `file-processing` BullMQ queue. It returns
   **202** with `{ fileId, jobId, status: "PENDING" }`.
2. `FileProcessingProcessor`:
   - marks the row `PROCESSING`;
   - runs the virus scan (`VirusScanService`). On malware it deletes the file and marks
     the row `QUARANTINED`. Scanner outages throw, so the job retries;
   - computes a SHA-256 and, for images, width/height (PNG, JPEG, GIF, WebP header
     parsing, no native deps);
   - moves the file to `UPLOAD_DIR/<folder>/<fileId><ext>` and marks it `READY` with its
     `originUrl`.
3. After the last attempt fails, the `failed` worker event marks the row `FAILED` with
   the error message.
4. `GET /uploads/files/:id` returns the status, metadata and CDN URLs once `READY`.
   Only the owner or an admin can see a file.

## Monitoring

The queue is registered with `QueueService`, so the existing admin endpoints cover it:

- `GET /queue/metrics` shows counts for `notification-email`, `certificate-pdf` and
  `file-processing`;
- `GET /queue/dead-letter` lists failed jobs across queues;
- `POST /queue/dead-letter/:queueName/:jobId/requeue` retries one;
- `GET /queue/:queueName/jobs/:id` shows a job's status to the user who submitted it.

Job options: 5 attempts, exponential backoff from 5 s, completed jobs kept for 24 h,
failed jobs kept for inspection.
