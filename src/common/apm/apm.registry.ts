const BUCKETS_SECONDS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

interface RequestSeries {
  method: string;
  route: string;
  status: string;
  buckets: number[];
  count: number;
  sum: number;
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

/** Process-local performance metrics, rendered in the Prometheus text format. */
export class ApmRegistry {
  private readonly requests = new Map<string, RequestSeries>();
  private readonly backups = { success: 0, failed: 0, lastSuccessSeconds: 0 };

  recordRequest(method: string, route: string, statusCode: number, seconds: number): void {
    const status = String(statusCode);
    const key = JSON.stringify([method, route, status]);
    let series = this.requests.get(key);
    if (!series) {
      series = { method, route, status, buckets: BUCKETS_SECONDS.map(() => 0), count: 0, sum: 0 };
      this.requests.set(key, series);
    }
    series.count += 1;
    series.sum += seconds;
    BUCKETS_SECONDS.forEach((limit, index) => {
      if (seconds <= limit) series.buckets[index] += 1;
    });
  }

  recordBackup(succeeded: boolean, completedAt = new Date()): void {
    if (succeeded) {
      this.backups.success += 1;
      this.backups.lastSuccessSeconds = completedAt.getTime() / 1000;
    } else {
      this.backups.failed += 1;
    }
  }

  render(): string {
    const memory = process.memoryUsage();
    const cpu = process.cpuUsage();
    const lines = [
      '# HELP http_request_duration_seconds HTTP request duration by route and status.',
      '# TYPE http_request_duration_seconds histogram',
    ];

    for (const series of this.requests.values()) {
      const labels = `method="${escapeLabel(series.method)}",route="${escapeLabel(series.route)}",status="${series.status}"`;
      BUCKETS_SECONDS.forEach((limit, index) => {
        lines.push(`http_request_duration_seconds_bucket{${labels},le="${limit}"} ${series.buckets[index]}`);
      });
      lines.push(
        `http_request_duration_seconds_bucket{${labels},le="+Inf"} ${series.count}`,
        `http_request_duration_seconds_sum{${labels}} ${series.sum}`,
        `http_request_duration_seconds_count{${labels}} ${series.count}`,
      );
    }

    lines.push(
      '# TYPE database_backup_runs_total counter',
      `database_backup_runs_total{result="success"} ${this.backups.success}`,
      `database_backup_runs_total{result="failed"} ${this.backups.failed}`,
      '# HELP database_backup_last_success_timestamp_seconds Zero until a backup succeeds in this process.',
      '# TYPE database_backup_last_success_timestamp_seconds gauge',
      `database_backup_last_success_timestamp_seconds ${this.backups.lastSuccessSeconds}`,
      '# TYPE process_resident_memory_bytes gauge',
      `process_resident_memory_bytes ${memory.rss}`,
      '# TYPE nodejs_heap_used_bytes gauge',
      `nodejs_heap_used_bytes ${memory.heapUsed}`,
      '# TYPE process_cpu_seconds_total counter',
      `process_cpu_seconds_total ${(cpu.user + cpu.system) / 1e6}`,
      '# TYPE process_uptime_seconds gauge',
      `process_uptime_seconds ${process.uptime()}`,
    );
    return `${lines.join('\n')}\n`;
  }
}

/** Shared by the HTTP middleware, the backup job and the metrics endpoint. */
export const apmRegistry = new ApmRegistry();
