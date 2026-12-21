import { Injectable, Logger } from '@nestjs/common';

/**
 * Minimal notifications module used by features (e.g. live session reminders)
 * to dispatch notifications to users.
 *
 * NOTE: This file was empty in the repository snapshot provided; the
 * implementation below is intentionally small and self-contained so that
 * live-session reminder dispatch can go through the notifications module
 * instead of introducing a new delivery path.
 */
export interface NotificationPayload {
  userId: string;
  title: string;
  body: string;
  /** Optional dedupe key so the same notification is never sent twice. */
  dedupeKey?: string;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  /**
   * Tracks dedupe keys that have already been dispatched. In a production
   * deployment this would be backed by a persistent store; keeping it here
   * guarantees idempotency for the lifetime of the process.
   */
  private readonly sentKeys = new Set<string>();

  /**
   * Send a notification to a single user. Returns true when the notification
   * was dispatched, or false when it was skipped because the dedupe key had
   * already been used.
   */
  async send(payload: NotificationPayload): Promise<boolean> {
    if (payload.dedupeKey) {
      if (this.sentKeys.has(payload.dedupeKey)) {
        return false;
      }
      this.sentKeys.add(payload.dedupeKey);
    }

    // Delivery is delegated to the configured transport. For now we log the
    // notification so the module remains usable without external providers.
    this.logger.log(
      `Notification to user ${payload.userId}: ${payload.title} - ${payload.body}`,
    );
    return true;
  }

  /**
   * Send the same notification to multiple users, skipping any user whose
   * dedupe key has already been dispatched.
   */
  async sendMany(payloads: NotificationPayload[]): Promise<number> {
    let sent = 0;
    for (const payload of payloads) {
      if (await this.send(payload)) {
        sent += 1;
      }
    }
    return sent;
  }
}
