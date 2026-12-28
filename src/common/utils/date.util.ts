const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Adds calendar days in UTC, independent of the server timezone and DST. */
export function addUtcDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

/**
 * Parses the inclusive upper bound of a date filter. A date-only value covers
 * the whole UTC day; a value with a time is used as given.
 */
export function parseRangeEnd(value: string): Date {
  return new Date(DATE_ONLY.test(value) ? `${value}T23:59:59.999Z` : value);
}
