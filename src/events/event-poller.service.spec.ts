import { EventPollerService, LedgerEvent, eventKey } from './event-poller.service';

describe('EventPollerService idempotency', () => {
  it('derives a unique key per event from ledger and event index', () => {
    expect(eventKey({ ledger: 10, eventIndex: 2 })).toBe('10:2');
    expect(eventKey({ ledger: 10, eventIndex: 3 })).toBe('10:3');
  });

  it('processes a replayed event only once', async () => {
    const handle = jest.fn();
    const service = new EventPollerService({ handle });
    const event: LedgerEvent = { ledger: 42, eventIndex: 0, payload: { amount: 100 } };

    await service.processEvent(event);
    await service.processEvent(event);

    expect(handle).toHaveBeenCalledTimes(1);
    expect(service.hasProcessed(event)).toBe(true);
  });

  it('processes distinct events independently', async () => {
    const handle = jest.fn();
    const service = new EventPollerService({ handle });

    await service.processEvents([
      { ledger: 1, eventIndex: 0, payload: {} },
      { ledger: 1, eventIndex: 1, payload: {} },
    ]);

    expect(handle).toHaveBeenCalledTimes(2);
  });
});
