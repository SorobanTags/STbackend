import { addUtcDays, parseRangeEnd } from './date.util';

describe('date utils', () => {
  it('adds and subtracts UTC days across month ends and DST changes', () => {
    const start = new Date('2026-03-07T12:00:00.000Z');
    expect(addUtcDays(start, 2).toISOString()).toBe('2026-03-09T12:00:00.000Z');
    expect(addUtcDays(start, -7).toISOString()).toBe('2026-02-28T12:00:00.000Z');
    expect(start.toISOString()).toBe('2026-03-07T12:00:00.000Z');
  });

  it('extends a date-only range end to the end of that UTC day', () => {
    expect(parseRangeEnd('2026-03-07').toISOString()).toBe('2026-03-07T23:59:59.999Z');
  });

  it('respects an explicit time and offset', () => {
    expect(parseRangeEnd('2026-03-07T10:00:00+01:00').toISOString()).toBe('2026-03-07T09:00:00.000Z');
  });
});
