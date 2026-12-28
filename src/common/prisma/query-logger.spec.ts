// Issue #245: database query logging.
import { QueryLogger, fingerprint, queryLoggerOptionsFromEnv } from './query-logger';

const sink = () => ({ debug: jest.fn(), warn: jest.fn() });
const opts = (o: Partial<ReturnType<typeof queryLoggerOptionsFromEnv>> = {}) => ({
  ...queryLoggerOptionsFromEnv({}),
  ...o,
});

describe('query logging (#245)', () => {
  it('reads env with safe defaults and rejects bad values', () => {
    expect(queryLoggerOptionsFromEnv({})).toEqual(expect.objectContaining({ mode: 'slow', slowMs: 500, logParams: false }));
    expect(queryLoggerOptionsFromEnv({ DB_QUERY_LOG: 'ALL', DB_SLOW_QUERY_MS: '50', DB_QUERY_LOG_PARAMS: 'true' }))
      .toEqual(expect.objectContaining({ mode: 'all', slowMs: 50, logParams: true }));
    expect(() => queryLoggerOptionsFromEnv({ DB_QUERY_LOG: 'verbose' })).toThrow('DB_QUERY_LOG');
    expect(() => queryLoggerOptionsFromEnv({ DB_SLOW_QUERY_MS: '-1' })).toThrow('DB_SLOW_QUERY_MS');
  });

  it('fingerprints statements so different values group together', () => {
    const a = fingerprint(`SELECT * FROM "users" WHERE "email" = 'a@b.c' AND "age" > 30 LIMIT $1`);
    const b = fingerprint(`SELECT * FROM "users"  WHERE "email" = 'x''y@z' AND "age" > 7 LIMIT $2`);
    expect(a).toBe(b);
    expect(fingerprint('SELECT 1 WHERE id IN ($1, $2, $3)')).toBe(fingerprint('SELECT 2 WHERE id IN ($1)'));
  });

  it('slow mode warns only on slow queries and never logs params by default', () => {
    const s = sink();
    const log = new QueryLogger(opts({ slowMs: 100 }), s);
    log.record({ query: 'SELECT 1', params: '["secret@example.com"]', duration: 5 });
    log.record({ query: 'SELECT 2', params: '["secret@example.com"]', duration: 250 });
    expect(s.debug).not.toHaveBeenCalled();
    expect(s.warn).toHaveBeenCalledTimes(1);
    expect(s.warn.mock.calls[0][0]).toMatch(/^slow query 250ms: SELECT 2$/);
    expect(s.warn.mock.calls[0][0]).not.toContain('secret');
  });

  it('all mode logs every query; params only when enabled; long SQL is truncated', () => {
    const s = sink();
    const log = new QueryLogger(opts({ mode: 'all', logParams: true, maxQueryLength: 20 }), s);
    log.record({ query: 'SELECT "id" FROM "courses" WHERE "x" = $1', params: '[1]', duration: 3 });
    expect(s.debug.mock.calls[0][0]).toMatch(/^query 3ms: SELECT "id" FROM "co… \(\d+ chars\) params=\[1\]$/);
  });

  it('off mode logs nothing but still keeps stats', () => {
    const s = sink();
    const log = new QueryLogger(opts({ mode: 'off', slowMs: 10 }), s);
    log.record({ query: 'SELECT 1', duration: 50 });
    expect(s.warn).not.toHaveBeenCalled();
    expect(log.snapshot()).toEqual(expect.objectContaining({ totalQueries: 1, slowQueries: 1 }));
  });

  it('aggregates per-statement stats and bounds memory', () => {
    const log = new QueryLogger(opts({ mode: 'off', slowMs: 100, maxFingerprints: 2 }), sink());
    log.record({ query: `SELECT * FROM a WHERE id = 'x'`, duration: 10 });
    log.record({ query: `SELECT * FROM a WHERE id = 'y'`, duration: 150 });
    log.record({ query: 'SELECT * FROM b', duration: 20 });
    log.record({ query: 'SELECT * FROM c', duration: 1 }); // evicts b (fewest calls)

    const snap = log.snapshot(5);
    expect(snap.distinctStatements).toBe(2);
    const a = snap.mostFrequent[0];
    expect(a).toEqual(expect.objectContaining({ calls: 2, totalMs: 160, avgMs: 80, maxMs: 150, slowCalls: 1 }));
    expect(snap.slowest[0].fingerprint).toBe(a.fingerprint);
    expect(snap.mostFrequent.map((q) => q.fingerprint)).not.toContain('SELECT * FROM b');

    log.reset();
    expect(log.snapshot()).toEqual(expect.objectContaining({ totalQueries: 0, distinctStatements: 0 }));
  });
});
