// retry.ts — issue #248: one retry policy for outbound calls.
//
// Exponential backoff with full jitter, a cap per delay, an overall deadline,
// and a classifier that decides what is worth retrying. By default only
// transient failures are retried: network errors, timeouts, 408/425/429 and
// 5xx. 4xx answers and programming errors fail straight away. A Retry-After
// header (seconds or HTTP date) is honoured, up to maxDelayMs.
import { Logger } from '@nestjs/common';

export interface RetryOptions {
  /** Total attempts including the first (default 3). */
  attempts?: number;
  /** First backoff delay in ms (default 300). */
  baseDelayMs?: number;
  /** Largest single delay in ms (default 5000). */
  maxDelayMs?: number;
  /** Give up once this much time has passed since the first attempt (ms). */
  deadlineMs?: number;
  /** Randomise delays (full jitter) to avoid thundering herds (default true). */
  jitter?: boolean;
  /** Whether an error is worth another attempt (default: isTransientError). */
  retryOn?: (error: unknown, attempt: number) => boolean;
  /** Name used in logs, e.g. "captcha.verify". */
  label?: string;
  logger?: Pick<Logger, 'warn'>;
  /** Injected for tests. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  now?: () => number;
}

const TRANSIENT_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'EPIPE',
  'EAI_AGAIN', 'ENOTFOUND', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'ERR_SOCKET_CONNECTION_TIMEOUT',
]);
const TRANSIENT_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

/** HTTP status from axios, fetch, AWS SDK or SDK-wrapped errors. */
export function errorStatus(error: unknown): number | undefined {
  const e = error as any;
  const status = e?.response?.status ?? e?.status ?? e?.statusCode ?? e?.$metadata?.httpStatusCode;
  return typeof status === 'number' ? status : undefined;
}

export function errorCode(error: unknown): string | undefined {
  const e = error as any;
  const code = e?.code ?? e?.cause?.code ?? e?.errno;
  return typeof code === 'string' ? code : undefined;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? 'unknown error');
}

/** Network failure, timeout, rate limit or server error. */
export function isTransientError(error: unknown): boolean {
  const status = errorStatus(error);
  if (status !== undefined) return TRANSIENT_STATUS.has(status) || (status >= 500 && status !== 501);
  const code = errorCode(error);
  if (code && TRANSIENT_CODES.has(code)) return true;
  const name = (error as any)?.name;
  if (name === 'AbortError' || name === 'TimeoutError' || name === 'FetchError') return true;
  // fetch() rejects with a bare TypeError on network failure
  if (error instanceof TypeError && /fetch failed|network/i.test(error.message)) return true;
  return /\b(timeout|timed out|socket hang up|ECONNRESET|ETIMEDOUT|service unavailable|bad gateway|too many requests)\b/i.test(
    errorMessage(error),
  );
}

/**
 * True only when the request certainly never reached the server, so even a
 * non-idempotent call (sending an SMS) can be repeated without duplicating it.
 */
export function isConnectionNotEstablished(error: unknown): boolean {
  const code = errorCode(error);
  return code === 'ECONNREFUSED' || code === 'EAI_AGAIN' || code === 'ENOTFOUND' || code === 'UND_ERR_CONNECT_TIMEOUT';
}

/** Delay from a Retry-After header, in ms, if the error carries one. */
export function retryAfterMs(error: unknown, now = Date.now()): number | undefined {
  const e = error as any;
  const headers = e?.response?.headers;
  const raw = typeof headers?.get === 'function' ? headers.get('retry-after') : headers?.['retry-after'];
  if (raw === undefined || raw === null || raw === '') return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(String(raw));
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

export function backoffDelay(attempt: number, opts: Pick<RetryOptions, 'baseDelayMs' | 'maxDelayMs' | 'jitter' | 'random'> = {}): number {
  const base = opts.baseDelayMs ?? 300;
  const max = opts.maxDelayMs ?? 5_000;
  const exp = Math.min(max, base * 2 ** (attempt - 1));
  return opts.jitter === false ? exp : Math.round((opts.random ?? Math.random)() * exp);
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Runs `fn`, retrying per the options. Non-retryable errors are rethrown as
 * they are; when attempts run out the last error is rethrown unchanged too, so
 * callers' existing error handling keeps working.
 */
export async function retry<T>(fn: (attempt: number) => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 3);
  const retryOn = options.retryOn ?? ((e: unknown) => isTransientError(e));
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const started = now();
  const label = options.label ?? 'operation';

  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      if (attempt >= attempts || !retryOn(error, attempt)) throw error;
      let delay = backoffDelay(attempt, options);
      const hinted = retryAfterMs(error, now());
      if (hinted !== undefined) delay = Math.min(Math.max(delay, hinted), options.maxDelayMs ?? 5_000);
      if (options.deadlineMs !== undefined && now() - started + delay > options.deadlineMs) throw error;
      options.logger?.warn(
        `${label} failed (attempt ${attempt}/${attempts}), retrying in ${delay}ms: ${errorMessage(error)}`,
      );
      await sleep(delay);
    }
  }
}
