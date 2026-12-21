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
  }

  /**
   * Returns whether the given event has already been processed.
   */
  hasProcessed(event: Pick<LedgerEvent, 'ledger' | 'eventIndex'>): boolean {
    return this.processedKeys.has(eventKey(event));
  }
}
