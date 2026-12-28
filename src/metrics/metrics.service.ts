import { Injectable } from '@nestjs/common';

/**
 * Lightweight in-process metrics registry.
 *
 * Exposes Prometheus-style text output via `render()` and is intentionally
 * dependency-free so it can be used from services and tests alike.
 */
@Injectable()
export class MetricsService {
  private readonly gauges = new Map<string, number>();
  private readonly counters = new Map<string, number>();

  /**
   * Record a gauge value.
   *
   * @param name metric name, e.g. `events_poller_lag_ledgers`
   * @param value current value
   * @param help optional help text emitted in the exposition output
   */
  setGauge(name: string, value: number, help?: string): void {
    this.gauges.set(name, value);
    if (help) {
      this.help.set(name, help);
    }
  }

  /**
   * Increment a counter by `amount` (defaults to 1).
   */
  incrementCounter(name: string, amount = 1, help?: string): void {
    const current = this.counters.get(name) ?? 0;
    this.counters.set(name, current + amount);
    if (help) {
      this.help.set(name, help);
    }
  }

  getGauge(name: string): number | undefined {
    return this.gauges.get(name);
  }

  getCounter(name: string): number | undefined {
    return this.counters.get(name);
  }

  private readonly help = new Map<string, string>();

  /**
   * Render all metrics in Prometheus text exposition format.
   */
  render(): string {
    const lines: string[] = [];

    for (const [name, value] of this.gauges) {
      const help = this.help.get(name);
      if (help) {
        lines.push(`# HELP ${name} ${help}`);
      }
      lines.push(`# TYPE ${name} gauge`);
      lines.push(`${name} ${value}`);
    }

    for (const [name, value] of this.counters) {
      const help = this.help.get(name);
      if (help) {
        lines.push(`# HELP ${name} ${help}`);
      }
      lines.push(`# TYPE ${name} counter`);
      lines.push(`${name} ${value}`);
    }

    return lines.join('\n');
  }
}
