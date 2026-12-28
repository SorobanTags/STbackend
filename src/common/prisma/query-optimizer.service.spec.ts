import { QueryOptimizerService } from './query-optimizer.service';

describe('QueryOptimizerService (#242)', () => {
  let service: QueryOptimizerService;

  beforeEach(() => {
    service = new QueryOptimizerService();
    service.setThresholdMs(100);
  });

  it('tracks slow queries above threshold and computes summary metrics', () => {
    service.recordQuery('Enrollment', 'findMany', 40);
    service.recordQuery('Course', 'findMany', 150, 'SELECT * FROM courses');
    service.recordQuery('ChainEvent', 'findMany', 250);

    const summary = service.getSlowQuerySummary();
    expect(summary.totalQueries).toBe(3);
    expect(summary.slowQueries).toBe(2);
    expect(summary.maxDurationMs).toBe(250);
    expect(summary.recentSlowQueries).toHaveLength(2);
    expect(summary.recentSlowQueries[0].model).toBe('Course');
  });

  it('builds cursor pagination args and clamps limit', () => {
    expect(service.buildCursorPagination({ limit: 500, maxLimit: 100 })).toEqual({
      take: 100,
    });
    expect(service.buildCursorPagination({ cursor: 'row-42', limit: 25 })).toEqual({
      take: 25,
      skip: 1,
      cursor: { id: 'row-42' },
    });
  });

  it('batches unique IDs in chunks to avoid N+1 queries', async () => {
    const chunks: string[][] = [];
    const result = await service.batchLoadByIds(
      ['a', 'b', 'a', 'c', 'd', 'e'],
      async (chunk) => {
        chunks.push(chunk);
        return chunk.map((id) => ({ id }));
      },
      2,
    );

    expect(chunks).toEqual([['a', 'b'], ['c', 'd'], ['e']]);
    expect(result).toHaveLength(5);
  });
});
