import { NotFoundException, BadRequestException } from '@nestjs/common';
import {
  RESOLUTION_PRESETS,
  TRANSCODE_ATTEMPTS,
  VideoTranscodeProcessor,
  VideoTranscodeService,
} from './video-transcode.service';

jest.mock('fluent-ffmpeg', () => jest.fn());

const config = (values: Record<string, string>) => ({
  get: jest.fn((key: string, fallback?: string) => values[key] ?? fallback),
});

const cdn = {
  attachCdnUrls: jest.fn((origin: string) => ({
    originUrl: origin,
    cdnUrl: `https://cdn.test${origin}`,
    fallbackUrl: `http://origin.test${origin}`,
    visibility: 'public',
  })),
};

describe('VideoTranscodeService (#208)', () => {
  let prisma: any;
  let queue: any;
  let service: VideoTranscodeService;

  const make = (env: Record<string, string> = {}) =>
    new VideoTranscodeService(queue, prisma, config(env) as any);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = {
      videoTranscode: {
        upsert: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn(),
      },
    };
    queue = { add: jest.fn().mockResolvedValue({ id: 'job-1' }), getJob: jest.fn() };
    service = make();
  });

  it('defaults to the local ffmpeg provider', () => {
    expect(service.provider).toBe('ffmpeg');
    expect(make({ TRANSCODE_PROVIDER: 'external' }).provider).toBe('external');
    expect(make({ TRANSCODE_PROVIDER: 'nonsense' }).provider).toBe('ffmpeg');
  });

  it('records a QUEUED transcode and queues the job with retries', async () => {
    const data = { videoId: 'v1', sourcePath: '/u/v.mp4', filename: 'v.mp4', subfolder: 'videos' };

    await expect(service.addTranscodeJob(data)).resolves.toBe('job-1');

    expect(prisma.videoTranscode.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { videoId: 'v1' },
        create: { videoId: 'v1', provider: 'ffmpeg', sourcePath: '/u/v.mp4' },
        update: expect.objectContaining({ status: 'QUEUED', progress: 0, failureReason: null }),
      }),
    );
    expect(queue.add).toHaveBeenCalledWith(
      'transcode',
      data,
      expect.objectContaining({ attempts: TRANSCODE_ATTEMPTS, backoff: expect.any(Object) }),
    );
    expect(prisma.videoTranscode.update).toHaveBeenCalledWith({
      where: { videoId: 'v1' },
      data: { queueJobId: 'job-1' },
    });
  });

  it('returns the persisted status and 404s for unknown videos', async () => {
    prisma.videoTranscode.findUnique.mockResolvedValueOnce({
      videoId: 'v1', provider: 'ffmpeg', status: 'READY', progress: 100,
      variants: { '720p': { url: 'x' } }, failureReason: null, completedAt: new Date(), updatedAt: new Date(),
    });
    await expect(service.getVideoStatus('v1')).resolves.toEqual(
      expect.objectContaining({ status: 'READY', variants: { '720p': { url: 'x' } } }),
    );

    prisma.videoTranscode.findUnique.mockResolvedValueOnce(null);
    await expect(service.getVideoStatus('nope')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('clamps progress below 100 until the transcode is ready', async () => {
    await service.markProcessing('v1', 140, 'ext-1');
    expect(prisma.videoTranscode.updateMany).toHaveBeenCalledWith({
      where: { videoId: 'v1', status: { in: ['QUEUED', 'PROCESSING'] } },
      data: { status: 'PROCESSING', progress: 99, externalJobId: 'ext-1' },
    });
  });

  describe('webhook', () => {
    const record = { videoId: 'v1', status: 'PROCESSING', progress: 10 };

    it('rejects unknown job ids', async () => {
      prisma.videoTranscode.findUnique.mockResolvedValue(null);
      await expect(
        service.handleWebhook({ jobId: 'x', status: 'completed' } as any, cdn as any),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('stores provider-hosted outputs as given and routes relative ones through the CDN', async () => {
      prisma.videoTranscode.findUnique.mockResolvedValue(record);

      await service.handleWebhook(
        {
          jobId: 'ext-1',
          status: 'completed',
          outputs: [
            { name: '1080p', url: 'https://transcoder.test/out/1080.mp4' },
            { name: '720p', url: '/uploads/videos/transcoded/v-720p.mp4' },
          ],
        },
        cdn as any,
      );

      const data = prisma.videoTranscode.update.mock.calls[0][0].data;
      expect(data.status).toBe('READY');
      expect(data.variants['1080p']).toEqual({ url: 'https://transcoder.test/out/1080.mp4' });
      expect(data.variants['720p'].url).toBe('https://cdn.test/uploads/videos/transcoded/v-720p.mp4');
    });

    it('needs outputs on completion', async () => {
      prisma.videoTranscode.findUnique.mockResolvedValue(record);
      await expect(
        service.handleWebhook({ jobId: 'ext-1', status: 'completed', outputs: [] }, cdn as any),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('marks failures and ignores late callbacks for finished jobs', async () => {
      prisma.videoTranscode.findUnique.mockResolvedValueOnce(record);
      await service.handleWebhook({ jobId: 'ext-1', status: 'failed', error: 'codec' }, cdn as any);
      expect(prisma.videoTranscode.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED', failureReason: 'codec' }) }),
      );

      prisma.videoTranscode.findUnique.mockResolvedValueOnce({ ...record, status: 'READY' });
      await expect(
        service.handleWebhook({ jobId: 'ext-1', status: 'processing', progress: 50 }, cdn as any),
      ).resolves.toEqual({ videoId: 'v1', status: 'READY', ignored: true });
    });
  });
});

describe('VideoTranscodeProcessor (#208)', () => {
  const transcode = {
    provider: 'external',
    markProcessing: jest.fn(),
    markReady: jest.fn(),
    markFailed: jest.fn(),
  };
  const external = { submit: jest.fn().mockResolvedValue('ext-9') };
  const processor = new VideoTranscodeProcessor(
    config({ UPLOAD_DIR: './uploads' }) as any,
    cdn as any,
    transcode as any,
    external as any,
  );

  beforeEach(() => jest.clearAllMocks());

  it('hands the job to the external service with an absolute source URL', async () => {
    const job: any = { id: '1', data: { videoId: 'v1', sourcePath: 'p', filename: 'v.mp4', subfolder: 'videos' } };

    await expect(processor.process(job)).resolves.toEqual({ provider: 'external', externalJobId: 'ext-9' });

    expect(external.submit).toHaveBeenCalledWith({
      videoId: 'v1',
      sourceUrl: 'http://origin.test/uploads/videos/v.mp4',
      presets: RESOLUTION_PRESETS,
    });
    expect(transcode.markProcessing).toHaveBeenCalledWith('v1', 0, 'ext-9');
  });

  it('only marks a video FAILED once retries are exhausted', async () => {
    const job: any = { id: '1', data: { videoId: 'v1' }, opts: { attempts: 3 }, attemptsMade: 1 };
    await processor.onFailed(job, new Error('boom'));
    expect(transcode.markFailed).not.toHaveBeenCalled();

    job.attemptsMade = 3;
    job.updateData = jest.fn();
    await processor.onFailed(job, new Error('boom'));
    expect(transcode.markFailed).toHaveBeenCalledWith('v1', 'boom');
  });
});
