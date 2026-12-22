// Issue #246: partition maintenance for analytics_events.
import {
  PartitionMaintenanceService, monthsToEnsure, partitionMonth, partitionsPastRetention,
} from './partition-maintenance.service';

describe('partition helpers (#246)', () => {
  it('parses partition names', () => {
    expect(partitionMonth('analytics_events_y2026m10')).toBe('2026-10-01');
    expect(partitionMonth('analytics_events_default')).toBeNull();
  });

  it('lists the current month plus the months ahead, across year ends', () => {
    expect(monthsToEnsure(new Date('2026-11-20T00:00:00Z'), 3)).toEqual(['2026-11-01', '2026-12-01', '2027-01-01', '2027-02-01']);
  });

  it('selects only whole months past retention, never the default partition', () => {
    const names = ['t_y2026m01', 't_y2026m05', 't_y2026m06', 't_y2026m12', 't_default'];
    const now = new Date('2026-12-22T00:00:00Z');
    // 6 months retention: cutoff 2026-06-01, so months ending on/before then go
    expect(partitionsPastRetention(names, now, 6)).toEqual(['t_y2026m01', 't_y2026m05']);
    expect(partitionsPastRetention(names, now, 0)).toEqual([]);
  });
});

describe('PartitionMaintenanceService (#246)', () => {
  const env = process.env;
  let prisma: any;
  let service: PartitionMaintenanceService;

  beforeEach(() => {
    process.env = { ...env, PARTITION_MONTHS_AHEAD: '2', ANALYTICS_EVENTS_RETENTION_MONTHS: '12' };
    prisma = {
      $queryRaw: jest.fn(),
      $queryRawUnsafe: jest.fn().mockResolvedValue([{ n: 0n }]),
      $executeRawUnsafe: jest.fn().mockResolvedValue(0),
    };
    service = new PartitionMaintenanceService(prisma);
    for (const level of ['warn', 'error', 'log']) jest.spyOn((service as any).logger, level).mockImplementation(() => undefined);
  });
  afterEach(() => { process.env = env; });

  const sqlOf = (call: any[]) => (Array.isArray(call[0]) ? call[0].join('?') : String(call[0]));

  function route(partitions: string[], opts: { partitioned?: boolean; failMonth?: string } = {}) {
    prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      if (sql.includes('pg_partitioned_table')) return [{ ok: opts.partitioned ?? true }];
      if (sql.includes('ensure_monthly_partition')) {
        if (values[1] === opts.failMonth) throw new Error('updated partition constraint for default partition would be violated');
        const [y, m] = String(values[1]).split('-');
        return [{ name: `${values[0]}_y${y}m${m}` }];
      }
      if (sql.includes('pg_inherits')) return partitions.map((name) => ({ name, bounds: '', est: 10, bytes: 8192n }));
      throw new Error(`unexpected ${sql}`);
    });
  }

  it('creates upcoming partitions and drops months past retention', async () => {
    route(['analytics_events_y2025m10', 'analytics_events_y2025m12', 'analytics_events_y2026m12', 'analytics_events_default']);
    const [result] = await service.runMaintenance(new Date('2026-12-22T00:00:00Z'));

    expect(result.ensured).toEqual(['analytics_events_y2026m12', 'analytics_events_y2027m01', 'analytics_events_y2027m02']);
    expect(result.dropped).toEqual(['analytics_events_y2025m10']);
    const ddl = prisma.$executeRawUnsafe.mock.calls.map(sqlOf);
    expect(ddl).toEqual([
      'ALTER TABLE "analytics_events" DETACH PARTITION "analytics_events_y2025m10"',
      'DROP TABLE "analytics_events_y2025m10"',
    ]);
    expect(result.errors).toEqual([]);
  });

  it('keeps everything when retention is unset', async () => {
    delete process.env.ANALYTICS_EVENTS_RETENTION_MONTHS;
    route(['analytics_events_y2001m01']);
    const [result] = await service.runMaintenance(new Date('2026-12-22T00:00:00Z'));
    expect(result.dropped).toEqual([]);
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
  });

  it('reports rows stuck in the default partition and per-month failures without stopping', async () => {
    route([], { failMonth: '2027-01-01' });
    prisma.$queryRawUnsafe.mockResolvedValue([{ n: 4n }]);
    const [result] = await service.runMaintenance(new Date('2026-12-22T00:00:00Z'));
    expect(result.defaultRows).toBe(4);
    expect(result.ensured).toHaveLength(2);
    expect(result.errors[0]).toMatch(/^ensure 2027-01-01: .*default partition/);
  });

  it('does nothing when the table is not partitioned yet', async () => {
    route([], { partitioned: false });
    const [result] = await service.runMaintenance();
    expect(result.errors[0]).toMatch(/not partitioned/);
    expect(result.ensured).toEqual([]);
  });
});
