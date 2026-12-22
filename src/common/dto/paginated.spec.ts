import { paginate, paginated, paginationArgs } from './paginated';
import { MAX_PAGE_SIZE } from './pagination-query.dto';

describe('pagination helpers (#185)', () => {
  it('defaults and bounds page/limit', () => {
    expect(paginationArgs()).toEqual({ page: 1, limit: 20, skip: 0, take: 20 });
    expect(paginationArgs({ page: 3, limit: 10 })).toEqual({ page: 3, limit: 10, skip: 20, take: 10 });
    expect(paginationArgs({ page: -4, limit: 10_000 })).toEqual({ page: 1, limit: MAX_PAGE_SIZE, skip: 0, take: MAX_PAGE_SIZE });
    expect(paginationArgs({ page: 'x' as any, limit: '7' as any })).toEqual({ page: 1, limit: 7, skip: 0, take: 7 });
  });

  it('builds the shared meta block', () => {
    expect(paginated(['a'], 41, 2, 20).meta).toEqual({
      total: 41, page: 2, limit: 20, pageCount: 3, totalPages: 3, hasNextPage: true,
    });
    expect(paginated([], 0, 1, 20).meta).toEqual(expect.objectContaining({ pageCount: 0, hasNextPage: false }));
  });

  it('runs findMany and count with the same where', async () => {
    const delegate = { findMany: jest.fn().mockResolvedValue([1, 2]), count: jest.fn().mockResolvedValue(12) };

    const result = await paginate(delegate, { where: { a: 1 }, orderBy: { id: 'asc' } }, { page: 2, limit: 5 });

    expect(delegate.findMany).toHaveBeenCalledWith({ where: { a: 1 }, orderBy: { id: 'asc' }, skip: 5, take: 5 });
    expect(delegate.count).toHaveBeenCalledWith({ where: { a: 1 } });
    expect(result).toEqual({ data: [1, 2], meta: expect.objectContaining({ total: 12, page: 2, pageCount: 3 }) });
  });
});
