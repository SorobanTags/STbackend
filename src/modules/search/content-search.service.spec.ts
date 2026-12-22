import { BadRequestException } from '@nestjs/common';
import { ContentSearchService, toSafeSnippet } from './content-search.service';

const sqlText = (call: any[]) => (call[0].strings as string[]).join('?');

describe('ContentSearchService (#206)', () => {
  let prisma: any;
  let service: ContentSearchService;

  beforeEach(() => {
    prisma = { $queryRaw: jest.fn() };
    service = new ContentSearchService(prisma);
  });

  it('escapes HTML and marks hits', () => {
    expect(toSafeSnippet('use <b>bias</b> <<<tape>>> & pins')).toBe(
      'use &lt;b&gt;bias&lt;/b&gt; <mark>tape</mark> &amp; pins',
    );
    expect(toSafeSnippet(null)).toBe('');
  });

  it('rejects too-short and unknown-type queries', async () => {
    await expect(service.search({ q: ' a ' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.search({ q: 'seam', types: ['course' as any] })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('searches lessons and questions in active courses with paging', async () => {
    prisma.$queryRaw
      .mockResolvedValueOnce([
        { type: 'lesson', id: 'l1', title: 'Seams', snippet: 'a <<<seam>>>', courseId: 'c1', courseTitle: 'Sewing', lessonId: 'l1', rank: '0.5' },
      ])
      .mockResolvedValueOnce([{ total: BigInt(21) }]);

    const result = await service.search({ q: 'seam', page: 2, limit: 10 });

    expect(result).toEqual(expect.objectContaining({ total: 21, totalPages: 3, page: 2, types: ['lesson', 'question'] }));
    expect(result.hits[0]).toEqual(expect.objectContaining({ snippet: 'a <mark>seam</mark>', rank: 0.5 }));

    const [pageCall] = prisma.$queryRaw.mock.calls;
    const text = sqlText(pageCall);
    expect(text).toContain('FROM "lessons" l');
    expect(text).toContain('FROM "questions" qn');
    expect(text).toContain(`c."status" = 'ACTIVE'`);
    expect(text).toContain('websearch_to_tsquery');
    // The user's query and paging are bound parameters, never spliced into SQL.
    expect(pageCall[0].values).toEqual(expect.arrayContaining(['seam', 10, 10]));
  });

  it('only quotes lesson bodies for free lessons', async () => {
    prisma.$queryRaw.mockResolvedValue([]);
    await service.search({ q: 'seam', types: ['lesson'] });
    const text = sqlText(prisma.$queryRaw.mock.calls[0]);
    expect(text).toContain(`CASE WHEN l."isFree"`);
    expect(text).not.toContain('FROM "questions"');
  });

  it('caps the page size at 50 and can scope to one course', async () => {
    prisma.$queryRaw.mockResolvedValue([]);
    const result = await service.search({ q: 'seam', limit: 500, courseId: 'c9' });
    expect(result.limit).toBe(50);
    expect(prisma.$queryRaw.mock.calls[0][0].values).toEqual(expect.arrayContaining(['c9']));
  });
});
