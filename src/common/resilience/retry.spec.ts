// Issue #248: shared retry policy.
import { backoffDelay, isConnectionNotEstablished, isTransientError, retry, retryAfterMs } from './retry';

const httpError = (status: number, headers: Record<string, string> = {}) =>
  Object.assign(new Error(`HTTP ${status}`), { response: { status, headers } });
const netError = (code: string) => Object.assign(new Error(code), { code });

describe('retry (#248)', () => {
  const sleep = jest.fn().mockResolvedValue(undefined);
  beforeEach(() => sleep.mockClear());

  it('classifies transient vs permanent failures', () => {
    for (const e of [httpError(503), httpError(429), httpError(408), netError('ECONNRESET'), netError('ETIMEDOUT'), new TypeError('fetch failed')]) {
      expect(isTransientError(e)).toBe(true);
    }
    for (const e of [httpError(400), httpError(401), httpError(404), httpError(501), new Error('Cannot read properties of undefined')]) {
      expect(isTransientError(e)).toBe(false);
    }
    expect(isConnectionNotEstablished(netError('ECONNREFUSED'))).toBe(true);
    expect(isConnectionNotEstablished(netError('ECONNRESET'))).toBe(false);
  });

  it('retries transient errors with exponential backoff, then succeeds', async () => {
    const fn = jest.fn().mockRejectedValueOnce(httpError(502)).mockRejectedValueOnce(netError('ECONNRESET')).mockResolvedValue('ok');

    await expect(retry(fn, { attempts: 3, baseDelayMs: 100, jitter: false, sleep })).resolves.toBe('ok');

    expect(fn).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([100, 200]);
  });

  it('does not retry permanent errors and rethrows the original error', async () => {
    const original = httpError(400);
    const fn = jest.fn().mockRejectedValue(original);
    await expect(retry(fn, { sleep })).rejects.toBe(original);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('rethrows the last error when attempts run out', async () => {
    const fn = jest.fn().mockRejectedValue(httpError(503));
    await expect(retry(fn, { attempts: 4, sleep })).rejects.toThrow('HTTP 503');
    expect(fn).toHaveBeenCalledTimes(4);
  });

  it('honours Retry-After, capped at maxDelayMs', async () => {
    const fn = jest.fn().mockRejectedValueOnce(httpError(429, { 'retry-after': '2' })).mockResolvedValue('ok');
    await retry(fn, { baseDelayMs: 10, maxDelayMs: 1500, jitter: false, sleep });
    expect(sleep).toHaveBeenCalledWith(1500);

    expect(retryAfterMs(httpError(429, { 'retry-after': 'Wed, 01 Jan 2031 00:00:10 GMT' }), Date.parse('2031-01-01T00:00:00Z'))).toBe(10_000);
    expect(retryAfterMs({ response: { headers: { get: () => '3' } } })).toBe(3000);
  });

  it('stops before exceeding the deadline', async () => {
    let t = 0;
    const fn = jest.fn().mockRejectedValue(httpError(503));
    await expect(retry(fn, { attempts: 10, baseDelayMs: 400, jitter: false, deadlineMs: 1000, sleep: async (ms) => { t += ms; }, now: () => t })).rejects.toThrow('503');
    // 400 + 800 would pass 1000 ms, so only the first wait happens
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('uses a custom classifier and jittered, capped delays', async () => {
    const fn = jest.fn().mockRejectedValueOnce(new Error('custom')).mockResolvedValue(1);
    await retry(fn, { retryOn: (e) => (e as Error).message === 'custom', sleep });
    expect(fn).toHaveBeenCalledTimes(2);

    expect(backoffDelay(10, { baseDelayMs: 100, maxDelayMs: 1000, jitter: false })).toBe(1000);
    expect(backoffDelay(3, { baseDelayMs: 100, random: () => 0.5 })).toBe(200);
  });
});
