import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { SearchService } from './search.service';

describe('SearchService', () => {
  let service: SearchService;
  let index: { search: jest.Mock; getDocument: jest.Mock; addDocuments: jest.Mock; deleteDocument: jest.Mock; updateSettings: jest.Mock };
  let client: { health: jest.Mock; index: jest.Mock };

  beforeEach(async () => {
    index = {
      search: jest.fn(),
      getDocument: jest.fn(),
      addDocuments: jest.fn(),
      deleteDocument: jest.fn(),
      updateSettings: jest.fn(),
    };
    client = { health: jest.fn(), index: jest.fn().mockReturnValue(index) };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        SearchService,
        { provide: ConfigService, useValue: { get: jest.fn((_k: string, d: unknown) => d) } },
      ],
    }).compile();

    service = moduleRef.get(SearchService);
    (service as any).client = client;
    (service as any).indexReady = true;
  });

  afterEach(() => {
    (service as any).retryTimer && clearTimeout((service as any).retryTimer);
  });

  it('returns empty hits for an empty query without calling Meilisearch', async () => {
    const result = await service.search({ query: '   ' });

    expect(result).toMatchObject({ hits: [], estimatedTotalHits: 0, totalPages: 0 });
    expect(index.search).not.toHaveBeenCalled();
  });

  it('searches active courses with escaped filters and maps pagination', async () => {
    index.search.mockResolvedValue({
      hits: [{ id: 'c1', title: 'Rust Basics' }],
      estimatedTotalHits: 21,
    });

    const result = await service.search({
      query: 'rust',
      category: 'Web "Dev"',
      page: 2,
      limit: 10,
    });

    expect(index.search).toHaveBeenCalledWith(
      'rust',
      expect.objectContaining({
        filter: 'status = ACTIVE AND category = "Web \\"Dev\\""',
        limit: 10,
        offset: 10,
      }),
    );
    expect(result).toMatchObject({
      hits: [{ id: 'c1', title: 'Rust Basics' }],
      estimatedTotalHits: 21,
      page: 2,
      limit: 10,
      totalPages: 3,
      query: 'rust',
    });
  });

  it('ping returns round-trip time when Meilisearch is available', async () => {
    client.health.mockResolvedValue({ status: 'available' });
    await expect(service.ping()).resolves.toEqual(expect.any(Number));
  });

  it('ping rejects when Meilisearch is unavailable', async () => {
    client.health.mockResolvedValue({ status: 'unavailable' });
    await expect(service.ping()).rejects.toThrow('Meilisearch not available');
  });

  it('getIndexFreshness returns 0 when the document is missing', async () => {
    index.getDocument.mockRejectedValue(new Error('not found'));
    await expect(service.getIndexFreshness('missing')).resolves.toBe(0);
  });

  it('getIndexFreshness returns lastIndexedAt for an indexed document', async () => {
    index.getDocument.mockResolvedValue({ id: 'c1', lastIndexedAt: 12345 });
    await expect(service.getIndexFreshness('c1')).resolves.toBe(12345);
  });
});
