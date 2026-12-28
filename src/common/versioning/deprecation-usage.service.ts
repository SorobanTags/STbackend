// deprecation-usage.service.ts — issue #186: usage of deprecated routes (policy §4).
import { Injectable, Logger } from '@nestjs/common';

export interface DeprecatedRouteUsage {
  route: string;
  calls: number;
  lastCalledAt: string;
  /** Distinct user agents seen (capped), to find consumers that still call it. */
  userAgents: string[];
}

const MAX_AGENTS = 20;

/** In-process counters; per instance, reset on restart. Logs feed long-term tracking. */
@Injectable()
export class DeprecationUsageService {
  private readonly logger = new Logger('DeprecatedApi');
  private readonly usage = new Map<string, { calls: number; lastCalledAt: Date; agents: Set<string> }>();

  record(route: string, userAgent?: string, userId?: string) {
    const entry = this.usage.get(route) ?? { calls: 0, lastCalledAt: new Date(0), agents: new Set<string>() };
    entry.calls++;
    entry.lastCalledAt = new Date();
    if (userAgent && entry.agents.size < MAX_AGENTS) entry.agents.add(userAgent.slice(0, 200));
    this.usage.set(route, entry);
    this.logger.warn(`deprecated route called: ${route} ua="${userAgent ?? ''}" user=${userId ?? 'anonymous'}`);
  }

  snapshot(): DeprecatedRouteUsage[] {
    return [...this.usage.entries()]
      .map(([route, e]) => ({ route, calls: e.calls, lastCalledAt: e.lastCalledAt.toISOString(), userAgents: [...e.agents] }))
      .sort((a, b) => b.calls - a.calls);
  }
}
