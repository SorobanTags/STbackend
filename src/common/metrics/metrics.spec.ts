import { EventEmitter } from 'events';
import { HttpMetrics } from './metrics';
import { MetricsController } from './metrics.controller';

describe('HttpMetrics', () => {
  it('records route templates in cumulative buckets', () => {
    const metrics = new HttpMetrics();
    metrics.observe('GET', '/courses/:id', '200', 0.2);
    const out = metrics.render();
    const labels = 'method="GET",route="/courses/:id",status="200"';
    expect(out).toContain(`_bucket{${labels},le="0.1"} 0`);
    expect(out).toContain(`_bucket{${labels},le="0.25"} 1`);
    expect(out).toContain(`_bucket{${labels},le="+Inf"} 1`);
  });

  it('tracks in-flight requests and hides unmatched URLs', () => {
    const metrics = new HttpMetrics();
    const res: any = Object.assign(new EventEmitter(), { statusCode: 404, writableFinished: true });
    metrics.middleware({ method: 'GET', url: '/secret' } as any, res, jest.fn());
    expect(metrics.render()).toContain('http_requests_in_flight 1');
    res.emit('close');
    const out = metrics.render();
    expect(out).toContain('http_requests_in_flight 0');
    expect(out).toContain('route="unmatched",status="404"');
    expect(out).not.toContain('/secret');
  });
});

describe('MetricsController', () => {
  const controller = (env: Record<string, string>) =>
    new MetricsController({ get: (key: string) => env[key] } as any);

  it('requires the configured token', () => {
    const c = controller({ METRICS_TOKEN: 'secret' });
    expect(() => c.metrics()).toThrow('Invalid metrics token');
    expect(() => c.metrics('Bearer nope')).toThrow('Invalid metrics token');
    expect(c.metrics('Bearer secret')).toContain('process_cpu_seconds_total');
  });

  it('fails closed in production without a token', () => {
    expect(() => controller({ NODE_ENV: 'production' }).metrics()).toThrow('not configured');
    expect(controller({}).metrics()).toContain('http_requests_in_flight');
  });
});
