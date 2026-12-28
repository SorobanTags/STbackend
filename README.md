# STbackend

## External Service Health Checks

The backend exposes health checks for its external service integrations. Each check reports a per-service status (`healthy` / `unhealthy`) along with an overall health status, and is surfaced through the existing health/status endpoint without changing the current response shape.

### Behavior

- Each configured external service is probed and reported individually.
- The overall status is `healthy` only when every external service check passes; otherwise it is `unhealthy`.
- Unhealthy services include a short reason so failures are easy to diagnose.

### Configuration

External service health checks are configured via environment variables (base URLs / endpoints for each integration). Services without configuration are skipped rather than reported as failures.

### Testing

Tests cover both healthy and unhealthy external service states, verifying per-service status and the aggregated overall health result.

## Handsoff notes

<!-- handsoff-issue-82 -->
- #82: Add tests for QueueService job enqueueing and failure handling

<!-- handsoff-issue-286 -->
- #286: Billing: Store currency and exchange rate used at purchase time

<!-- handsoff-issue-277 -->
- #277: Uploads: Add virus scanning hook before storing files

<!-- handsoff-issue-266 -->
- #266: Moderation: Add bulk moderation actions for flagged content

<!-- handsoff-issue-267 -->
- #267: Moderation: Add automatic profanity filter for discussions

<!-- handsoff-issue-275 -->
- #275: Wishlist: Notify users when a wishlisted course drops in price

<!-- handsoff-issue-281 -->
- #281: Discussions: Add mention notifications

<!-- handsoff-issue-252 -->
- #252: KYC: Add audit trail for reviewer decisions

<!-- handsoff-issue-292 -->
- #292: Search: Add typo tolerance and synonyms for course search

<!-- handsoff-issue-293 -->
- #293: Search: Add search query analytics

<!-- handsoff-issue-296 -->
- #296: Events: Add dead-letter handling for failed on-chain event processing
