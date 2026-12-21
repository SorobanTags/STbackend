import { Injectable, Logger } from '@nestjs/common';

export interface LedgerEvent {
  ledger: number;
  eventIndex: number;
  payload: Record<string, unknown>;
}

export interface EventHandler {
  handle(event: LedgerEvent): Promise<void> | void;
}

/**
 * Recommended alert threshold for the poller lag gauge (in ledgers).
 * Alert when the poller falls more than this many ledgers behind the latest ledger.
 */
export const POLLER_LAG_ALERT_THRESHOLD = 10;

/**
 * Derives the unique idempotency key for an event from its ledger and index.
 * Reprocessing the same event always yields the same key.
 */
export function eventKey(event: Pick<LedgerEvent, 'ledger' | 'eventIndex'>): string {
  return `${event.ledger}:${event.eventIndex}`;
}

@Injectable()
export class EventPollerService {
  private readonly logger = new Logger(EventPollerService.name);
  private readonly processedKeys = new Set<string>();
  private lastProcessedLedger = 0;
  private pollerLag = 0;

  constructor(private readonly handler: EventHandler) {}

  /**
   * Processes a batch of events idempotently. Any event whose key has already
   * been processed is skipped so state is never changed twice.
   */
  async processEvents(events: LedgerEvent[]): Promise<void> {
    for (const event of events) {
      await this.processEvent(event);
    }
  }

  /**
   * Processes a single event idempotently, keyed by ledger and event index.
   */
  async processEvent(event: LedgerEvent): Promise<void> {
    const key = eventKey(event);
    if (this.processedKeys.has(key)) {
      this.logger.debug(`Skipping already processed event ${key}`);
      return;
    }

    await this.handler.handle(event);
    this.processedKeys.add(key);
    if (event.ledger > this.lastProcessedLedger) {
      this.lastProcessedLedger = event.ledger;
    }
  }

  /**
   * Records the poller lag gauge: the number of ledgers the poller is behind
   * the latest known ledger. Exposed for metrics scraping/alerting.
   */
  recordPollerLag(latestLedger: number): number {
    const lag = Math.max(0, latestLedger - this.lastProcessedLedger);
    this.pollerLag = lag;
    if (lag > POLLER_LAG_ALERT_THRESHOLD) {
      this.logger.warn(
        `Event poller lag ${lag} exceeds alert threshold ${POLLER_LAG_ALERT_THRESHOLD}`,
      );
    }
    return lag;
  }

  /**
   * Returns the most recently recorded poller lag gauge value.
   */
  getPollerLag(): number {
    return this.pollerLag;
  }

  /**
   * Returns whether the given event has already been processed.
   */
  hasProcessed(event: Pick<LedgerEvent, 'ledger' | 'eventIndex'>): boolean {
    return this.processedKeys.has(eventKey(event));
  }
}
