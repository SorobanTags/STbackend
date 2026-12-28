// Issue #195: advanced analytics endpoints.
import { BadRequestException } from '@nestjs/common';
import { AnalyticsInsightsService } from './analytics-insights.service';
import { AnalyticsService } from './analytics.service';


describe('AnalyticsInsightsService (#195)', () => {
  let prisma: any;
  let service: AnalyticsInsightsService;

  beforeEach(() => {
    prisma = { $queryRaw: jest.fn() };
    service = new AnalyticsInsightsService(prisma, new AnalyticsService(prisma));
  });

  it('every query enforces the bounded range', async () => {
    await expect(service.timeseries({ from: '2026-01-01', to: '2026-06-01' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.funnel({ from: undefined as any, to: undefined as any, steps: ['a', 'b'] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.retention({ from: '2026-02-01', to: '2026-01-01' })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  describe('timeseries', () => {
    it('fills empty buckets and converts bigint counts', async () => {
      prisma.$queryRaw.mockResolvedValue([
        { bucket: new Date('2026-12-01T00:00:00Z'), events: 5n, users: 2n },
        { bucket: new Date('2026-12-03T00:00:00Z'), events: 1n, users: 1n },
      ]);

      const result = await service.timeseries({ from: '2026-12-01T00:00:00Z', to: '2026-12-03T23:00:00Z', eventType: 'click' });

      expect(result.points).toEqual([
        { bucket: '2026-12-01T00:00:00.000Z', events: 5, uniqueUsers: 2 },
        { bucket: '2026-12-02T00:00:00.000Z', events: 0, uniqueUsers: 0 },
        { bucket: '2026-12-03T00:00:00.000Z', events: 1, uniqueUsers: 1 },
      ]);
      expect(result.totalEvents).toBe(6);
    });

    it('aligns weekly buckets to Monday like date_trunc', async () => {
      prisma.$queryRaw.mockResolvedValue([]);
      const result = await service.timeseries({ from: '2026-12-02T10:00:00Z', to: '2026-12-15T00:00:00Z', interval: 'week' });
      expect(result.points.map((p) => p.bucket)).toEqual(['2026-11-30T00:00:00.000Z', '2026-12-07T00:00:00.000Z', '2026-12-14T00:00:00.000Z']);
    });

    it('rejects unknown intervals', async () => {
      await expect(service.timeseries({ from: '2026-12-01', to: '2026-12-02', interval: 'minute' as any })).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  it('active users reports stickiness', async () => {
    prisma.$queryRaw.mockResolvedValue([{ dau: 25n, wau: 60n, mau: 100n }]);
    await expect(service.activeUsers('2026-12-20T00:00:00Z')).resolves.toEqual({
      asOf: '2026-12-20T00:00:00.000Z', dau: 25, wau: 60, mau: 100, stickiness: 25,
    });
  });

  describe('funnel', () => {
    it('chains one CTE per step and computes conversion', async () => {
      prisma.$queryRaw.mockResolvedValue([{ c1: 200n, c2: 80n, c3: 20n }]);

      const result = await service.funnel({
        from: '2026-12-01', to: '2026-12-15', steps: ['course_view', 'enrollment_start', 'lesson_complete'], windowHours: 48,
      });

      expect(result.steps).toEqual([
        { step: 1, eventType: 'course_view', users: 200, conversionFromStart: 100, conversionFromPrevious: 100, dropOff: 0 },
        { step: 2, eventType: 'enrollment_start', users: 80, conversionFromStart: 40, conversionFromPrevious: 40, dropOff: 120 },
        { step: 3, eventType: 'lesson_complete', users: 20, conversionFromStart: 10, conversionFromPrevious: 25, dropOff: 60 },
      ]);
      expect(result.overallConversion).toBe(10);
      expect(result.windowHours).toBe(48);
      // event types are bound parameters, never spliced into SQL
      const query = prisma.$queryRaw.mock.calls[0][0];
      expect(JSON.stringify(query.strings ?? query)).not.toContain('enrollment_start');
    });

    it('needs 2–6 steps', async () => {
      await expect(service.funnel({ from: '2026-12-01', to: '2026-12-02', steps: ['only'] })).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  it('retention builds cohort rows and leaves future weeks null', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-10T00:00:00Z'));
    try {
      prisma.$queryRaw.mockResolvedValue([
        { cohort: new Date('2026-11-23T00:00:00Z'), period: null, users: 10n },
        { cohort: new Date('2026-11-23T00:00:00Z'), period: 0, users: 10n },
        { cohort: new Date('2026-11-23T00:00:00Z'), period: 1, users: 4n },
        { cohort: new Date('2026-12-07T00:00:00Z'), period: null, users: 5n },
        { cohort: new Date('2026-12-07T00:00:00Z'), period: 0, users: 2n },
      ]);

      const result = await service.retention({ from: '2026-11-20', to: '2026-12-09', periods: 3 });

      expect(result.cohorts).toEqual([
        { cohortWeek: '2026-11-23T00:00:00.000Z', size: 10, retention: [100, 40, 0] },
        { cohortWeek: '2026-12-07T00:00:00.000Z', size: 5, retention: [40, null, null] },
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('top paths caps the limit', async () => {
    prisma.$queryRaw.mockResolvedValue([{ path: '/courses', views: 9n, users: 4n }]);
    await expect(service.topPaths({ from: '2026-12-01', to: '2026-12-02', limit: 500 })).resolves.toEqual([
      { path: '/courses', views: 9, uniqueVisitors: 4 },
    ]);
    const values = prisma.$queryRaw.mock.calls[0].slice(1);
    expect(values).toContain(100);
  });
});
