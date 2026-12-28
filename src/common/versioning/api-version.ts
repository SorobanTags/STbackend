// api-version.ts — issue #186: implements docs/API_VERSIONING.md.
import { SetMetadata } from '@nestjs/common';

export const API_DEPRECATION_KEY = 'api:deprecation';
export const API_VERSION_HEADER = 'X-API-Version';
export const DAY_MS = 24 * 60 * 60 * 1000;

/** Minimum days between deprecation and sunset (docs/API_VERSIONING.md §3). */
export const MIN_NOTICE_DAYS = { standard: 90, critical: 180, security: 7 } as const;
export type DeprecationKind = keyof typeof MIN_NOTICE_DAYS;

export interface DeprecationOptions {
  /** ISO date the endpoint became deprecated (headers deployed). */
  since: string;
  /** ISO date after which it returns 410 Gone. */
  sunset: string;
  /** Replacement endpoint, e.g. "/api/v1/courses/search". */
  replacement?: string;
  /** Migration docs (the `api-deprecation` issue or changelog entry). */
  link?: string;
  /**
   * `critical` for money-moving, enrollment, certificate, auth or
   * contract-facing endpoints (180 days), `security` for emergency removals.
   */
  kind?: DeprecationKind;
}

export interface DeprecationInfo extends DeprecationOptions {
  sinceDate: Date;
  sunsetDate: Date;
}

/**
 * Checks a deprecation against the policy. Throws at decoration time, so a
 * too-short notice period fails at boot (and in tests) instead of in production.
 */
export function validateDeprecation(options: DeprecationOptions): DeprecationInfo {
  const sinceDate = new Date(options.since);
  const sunsetDate = new Date(options.sunset);
  if (Number.isNaN(sinceDate.getTime()) || Number.isNaN(sunsetDate.getTime())) {
    throw new Error(`@Deprecated: since/sunset must be ISO dates (got ${options.since}, ${options.sunset})`);
  }
  const kind = options.kind ?? 'standard';
  const minDays = MIN_NOTICE_DAYS[kind];
  const noticeDays = (sunsetDate.getTime() - sinceDate.getTime()) / DAY_MS;
  if (noticeDays < minDays) {
    throw new Error(
      `@Deprecated: ${kind} deprecations need at least ${minDays} days notice; ${options.since} → ${options.sunset} is ${Math.floor(noticeDays)}`,
    );
  }
  return { ...options, kind, sinceDate, sunsetDate };
}

/**
 * Marks a route deprecated. Until `sunset` every response carries the
 * Deprecation, Sunset, Link and Warning headers; afterwards it returns 410 Gone.
 *
 *   @Deprecated({ since: '2027-01-01', sunset: '2027-04-01', replacement: '/api/v1/new' })
 */
export const Deprecated = (options: DeprecationOptions) => SetMetadata(API_DEPRECATION_KEY, validateDeprecation(options));

/** "api/v1" → "v1"; anything without a /vN segment is v1. */
export function resolveApiVersion(prefix?: string | null): string {
  const match = /(?:^|\/)(v\d+)(?:\/|$)/i.exec(prefix ?? '');
  return match ? match[1].toLowerCase() : 'v1';
}

/** IMF-fixdate (RFC 8594 Sunset). */
export const httpDate = (d: Date) => d.toUTCString();

/** Headers documented in docs/API_VERSIONING.md §2. */
export function deprecationHeaders(info: DeprecationInfo): Record<string, string> {
  const headers: Record<string, string> = {
    Deprecation: `@${Math.floor(info.sinceDate.getTime() / 1000)}`,
    Sunset: httpDate(info.sunsetDate),
  };
  if (info.link) headers.Link = `<${info.link}>; rel="deprecation"; type="text/html"`;
  const day = info.sunsetDate.toISOString().slice(0, 10);
  headers.Warning = `299 - "This endpoint is deprecated and will be removed on ${day}.${
    info.replacement ? ` Use ${info.replacement} instead.` : ''
  }"`;
  return headers;
}
