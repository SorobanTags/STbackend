import type { NextFunction, Request, Response } from 'express';
import { monitorEventLoopDelay } from 'perf_hooks';

const BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

interface Series {
  labels: string;
  count: number;
  sum: number;
  buckets: number[];
}

const escapeLabel = (value: string) =>
  value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

/** Minimal registry emitting the Prometheus text exposition format (0.0.4). */
export class HttpMetrics {
  private readonly series = new Map<string, Series>();
  private readonly loopDelay = monitorEventLoopDelay({ resolution: 20 });
  private inFlight = 0;

  constructor() {
    this.loopDelay.enable();
  }

  readonly middleware = (req: Request, res: Response, next: NextFunction) => {
    const start = process.hrtime.bigint();
    this.inFlight += 1;
    // 'close' fires for both completed and aborted responses.
    res.once('close', () => {
      this.inFlight -= 1;
      // Route templates, never raw URLs, keep label cardinality bounded.
      const route =
        typeof req.route?.path === 'string' && req.route.path !== '*'
          ? `${req.baseUrl ?? ''}${req.route.path}`
          : 'unmatched';
      const status = res.writableFinished ? String(res.statusCode) : 'aborted';
      this.observe(req.method, route, status, Number(process.hrtime.bigint() - start) / 1e9);
    });
    next();
  };

  observe(method: string, route: string, status: string, seconds: number) {
    const labels = `method="${escapeLabel(method)}",route="${escapeLabel(route)}",status="${escapeLabel(status)}"`;
    let entry = this.series.get(labels);
    if (!entry) {
      entry = { labels, count: 0, sum: 0, buckets: BUCKETS.map(() => 0) };
      this.series.set(labels, entry);
    }
    entry.count += 1;
    entry.sum += seconds;
    BUCKETS.forEach((le, i) => {
      if (seconds <= le) entry.buckets[i] += 1;
    });
  }

  render(): string {
    const lines = [
      '# HELP http_request_duration_seconds HTTP request duration.',
      '# TYPE http_request_duration_seconds histogram',
    ];
    for (const { labels, count, sum, buckets } of this.series.values()) {
      BUCKETS.forEach((le, i) =>
        lines.push(`http_request_duration_seconds_bucket{${labels},le="${le}"} ${buckets[i]}`),
      );
      lines.push(
        `http_request_duration_seconds_bucket{${labels},le="+Inf"} ${count}`,
        `http_request_duration_seconds_sum{${labels}} ${sum}`,
        `http_request_duration_seconds_count{${labels}} ${count}`,
      );
    }

    const gauge = (name: string, help: string, value: number, type = 'gauge') =>
      lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, `${name} ${value}`);
    const memory = process.memoryUsage();
    const cpu = process.cpuUsage();
    const p99 = this.loopDelay.percentile(99) / 1e9;
    this.loopDelay.reset();
    gauge('http_requests_in_flight', 'Requests currently being served.', this.inFlight);
    gauge('process_resident_memory_bytes', 'Resident memory size.', memory.rss);
    gauge('nodejs_heap_used_bytes', 'V8 heap in use.', memory.heapUsed);
    gauge('nodejs_eventloop_delay_p99_seconds', 'p99 event loop delay since last scrape.', p99);
    gauge('process_start_time_seconds', 'Process start time.', Date.now() / 1000 - process.uptime());
    gauge('process_cpu_seconds_total', 'CPU time used.', (cpu.user + cpu.system) / 1e6, 'counter');
    return `${lines.join('\n')}\n`;
  }
}

export const httpMetrics = new HttpMetrics();
