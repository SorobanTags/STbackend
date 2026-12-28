// video-transcode.service.ts — video transcoding (#208: persisted state, external provider)
import { Injectable, Logger, BadRequestException, NotFoundException } from '@nestjs/common';
import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Queue, Job } from 'bullmq';
import { Prisma, VideoTranscodeStatus } from '@prisma/client';
import * as ffmpeg from 'fluent-ffmpeg';
import * as path from 'path';
import * as fs from 'fs';
import { ConfigService } from '@nestjs/config';
import { CdnService, MediaDeliveryUrls } from './cdn.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { ExternalTranscodeClient, TranscodePreset } from './external-transcode.client';
import { TranscodeWebhookDto } from './dto/transcode-webhook.dto';

type TranscodedUploadResult = MediaDeliveryUrls & { url: string };

export enum VideoStatus {
  PROCESSING = 'PROCESSING',
  READY = 'READY',
  FAILED = 'FAILED',
}

export interface TranscodeJobData {
  videoId: string;
  sourcePath: string;
  filename: string;
  subfolder: string;
}

export interface TranscodeFailure {
  status: VideoStatus.FAILED;
  reason: string;
}

export const TRANSCODE_QUEUE = 'video-transcode';

const VIDEO_MIME_TYPES = ['video/mp4', 'video/quicktime', 'video/x-msvideo', 'video/x-matroska'];

export type TranscodeProviderName = 'ffmpeg' | 'external';

/** Attempts per job before it is marked FAILED; retried with exponential backoff. */
export const TRANSCODE_ATTEMPTS = 3;

export const RESOLUTION_PRESETS: TranscodePreset[] = [
  { name: '1080p', size: '1920x1080', videoBitrate: '4000k' },
  { name: '720p', size: '1280x720', videoBitrate: '2500k' },
  { name: '480p', size: '854x480', videoBitrate: '1000k' },
];

@Injectable()
export class VideoTranscodeService {
  private readonly logger = new Logger(VideoTranscodeService.name);

  constructor(
    @InjectQueue(TRANSCODE_QUEUE) private readonly transcodeQueue: Queue,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /** TRANSCODE_PROVIDER, defaulting to the local ffmpeg worker. */
  get provider(): TranscodeProviderName {
    return this.config.get<string>('TRANSCODE_PROVIDER', 'ffmpeg') === 'external' ? 'external' : 'ffmpeg';
  }

  validateVideoFormat(mimetype: string) {
    if (!VIDEO_MIME_TYPES.includes(mimetype)) {
      throw new BadRequestException(`Video format ${mimetype} is not supported.`);
    }
  }

  async addTranscodeJob(data: TranscodeJobData): Promise<string> {
    const provider = this.provider;
    // A re-upload of the same video starts a fresh transcode.
    await this.prisma.videoTranscode.upsert({
      where: { videoId: data.videoId },
      create: { videoId: data.videoId, provider, sourcePath: data.sourcePath },
      update: {
        provider,
        sourcePath: data.sourcePath,
        status: VideoTranscodeStatus.QUEUED,
        progress: 0,
        queueJobId: null,
        externalJobId: null,
        variants: Prisma.DbNull,
        failureReason: null,
        completedAt: null,
      },
    });
    const job = await this.transcodeQueue.add('transcode', data, {
      attempts: TRANSCODE_ATTEMPTS,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: 100,
      removeOnFail: 500,
    });
    await this.prisma.videoTranscode.update({
      where: { videoId: data.videoId },
      data: { queueJobId: String(job.id) },
    });
    this.logger.log(`Added ${provider} transcode job ${job.id} for video ${data.videoId}`);
    return job.id as string;
  }

  /** Persisted transcode state for a video; 404 when none was started. */
  async getVideoStatus(videoId: string) {
    const record = await this.prisma.videoTranscode.findUnique({ where: { videoId } });
    if (!record) throw new NotFoundException(`No transcode found for video ${videoId}`);
    return {
      videoId: record.videoId,
      provider: record.provider,
      status: record.status,
      progress: record.progress,
      variants: record.variants ?? null,
      failureReason: record.failureReason,
      completedAt: record.completedAt,
      updatedAt: record.updatedAt,
    };
  }

  async markProcessing(videoId: string, progress: number, externalJobId?: string): Promise<void> {
    await this.prisma.videoTranscode.updateMany({
      where: { videoId, status: { in: [VideoTranscodeStatus.QUEUED, VideoTranscodeStatus.PROCESSING] } },
      data: {
        status: VideoTranscodeStatus.PROCESSING,
        progress: Math.max(0, Math.min(99, Math.round(progress))),
        ...(externalJobId ? { externalJobId } : {}),
      },
    });
  }

  async markReady(videoId: string, variants: Record<string, unknown>): Promise<void> {
    await this.prisma.videoTranscode.update({
      where: { videoId },
      data: {
        status: VideoTranscodeStatus.READY,
        progress: 100,
        variants: variants as Prisma.InputJsonValue,
        failureReason: null,
        completedAt: new Date(),
      },
    });
  }

  async markFailed(videoId: string, reason: string): Promise<void> {
    await this.prisma.videoTranscode.updateMany({
      where: { videoId, status: { not: VideoTranscodeStatus.READY } },
      data: { status: VideoTranscodeStatus.FAILED, failureReason: reason.slice(0, 1000), completedAt: new Date() },
    });
  }

  /**
   * Callback from the external transcoding service. Unknown job ids are
   * rejected; repeated or late callbacks for a finished job are ignored.
   */
  async handleWebhook(dto: TranscodeWebhookDto, cdn: CdnService) {
    const record = await this.prisma.videoTranscode.findUnique({ where: { externalJobId: dto.jobId } });
    if (!record) throw new NotFoundException(`Unknown transcode job ${dto.jobId}`);
    if (record.status === VideoTranscodeStatus.READY || record.status === VideoTranscodeStatus.FAILED) {
      return { videoId: record.videoId, status: record.status, ignored: true };
    }

    if (dto.status === 'processing') {
      await this.markProcessing(record.videoId, dto.progress ?? record.progress);
      return { videoId: record.videoId, status: VideoTranscodeStatus.PROCESSING };
    }
    if (dto.status === 'failed') {
      await this.markFailed(record.videoId, dto.error || 'External transcoding failed');
      return { videoId: record.videoId, status: VideoTranscodeStatus.FAILED };
    }

    const outputs = dto.outputs ?? [];
    if (!outputs.length) {
      throw new BadRequestException('A completed callback must include outputs');
    }
    const variants: Record<string, TranscodedUploadResult | { url: string }> = {};
    for (const output of outputs) {
      // Absolute URLs are served by the provider; paths are ours and go through the CDN.
      if (/^https?:\/\//i.test(output.url)) {
        variants[output.name] = { url: output.url };
      } else {
        const delivery = cdn.attachCdnUrls(output.url, { visibility: 'public' });
        variants[output.name] = { ...delivery, url: delivery.cdnUrl };
      }
    }
    await this.markReady(record.videoId, variants);
    return { videoId: record.videoId, status: VideoTranscodeStatus.READY };
  }

  async getJobStatus(jobId: string) {
    const job = await this.transcodeQueue.getJob(jobId);
    if (!job) {
      return null;
    }
    const state = await job.getState();
    const failed = state === 'failed';
    return {
      id: job.id,
      progress: job.progress,
      status: failed ? VideoStatus.FAILED : state,
      result: job.returnvalue,
      failedReason: job.failedReason,
    };
  }
}

@Processor(TRANSCODE_QUEUE)
export class VideoTranscodeProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoTranscodeProcessor.name);
  private readonly uploadDir: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly cdnService: CdnService,
    private readonly transcodeService: VideoTranscodeService,
    private readonly externalClient: ExternalTranscodeClient,
  ) {
    super();
    this.uploadDir = this.configService.get<string>('UPLOAD_DIR', './uploads');
  }

  async process(job: Job<TranscodeJobData, any, string>): Promise<any> {
    this.logger.log(`Processing transcode job ${job.id} for video ${job.data.videoId}`);
    const { videoId, sourcePath, filename, subfolder } = job.data;

    if (this.transcodeService.provider === 'external') {
      const originUrl = `/uploads/${subfolder.replace(/\\/g, '/')}/${filename}`;
      // The service fetches the source over HTTP, so give it the absolute origin URL.
      const { fallbackUrl: sourceUrl } = this.cdnService.attachCdnUrls(originUrl, { visibility: 'public' });
      const externalJobId = await this.externalClient.submit({
        videoId,
        sourceUrl,
        presets: RESOLUTION_PRESETS,
      });
      await this.transcodeService.markProcessing(videoId, 0, externalJobId);
      // Completion arrives on POST /webhooks/transcode.
      return { provider: 'external', externalJobId };
    }

    await this.transcodeService.markProcessing(videoId, 0);
    const outputUrls: Record<string, TranscodedUploadResult> = {};
    const baseFilename = path.parse(filename).name;

    for (const [index, preset] of RESOLUTION_PRESETS.entries()) {
      const outputFilename = `${baseFilename}-${preset.name}.mp4`;
      const outputSubfolder = path.join(subfolder, 'transcoded');
      const outputDir = path.join(this.uploadDir, outputSubfolder);
      
      if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
      }
      
      const outputPath = path.join(outputDir, outputFilename);

      await new Promise<void>((resolve, reject) => {
        ffmpeg(sourcePath)
          .outputOptions([
            `-vf scale=${preset.size}`,
            `-b:v ${preset.videoBitrate}`,
            '-c:v libx264',
            '-c:a aac',
            '-movflags +faststart'
          ])
          .output(outputPath)
          .on('progress', async (progress) => {
            const overallProgress = Math.round(((index + (progress.percent || 0) / 100) / RESOLUTION_PRESETS.length) * 100);
            await job.updateProgress(overallProgress);
            await this.transcodeService.markProcessing(videoId, overallProgress);
          })
          .on('end', () => resolve())
          .on('error', (err) => reject(err))
          .run();
      });

      const originUrl = `/uploads/${outputSubfolder.replace(/\\/g, '/')}/${outputFilename}`;
      const delivery = this.cdnService.attachCdnUrls(originUrl, { visibility: 'public' });
      outputUrls[preset.name] = {
        ...delivery,
        url: delivery.cdnUrl
      };
    }
    
    await job.updateProgress(100);
    await this.transcodeService.markReady(videoId, outputUrls);
    this.logger.log(`Completed transcode job ${job.id}`);
    
    return outputUrls;
  }

  // Without @OnWorkerEvent this handler was never called, so failed videos
  // stayed "processing" forever.
  @OnWorkerEvent('failed')
  async onFailed(job: Job<TranscodeJobData, any, string>, error: Error): Promise<void> {
    const reason = error?.message || 'Video transcoding failed';
    const attempts = job.opts?.attempts ?? 1;
    if (job.attemptsMade < attempts) {
      this.logger.warn(
        `Transcode job ${job.id} for video ${job.data.videoId} failed (attempt ${job.attemptsMade}/${attempts}), retrying: ${reason}`,
      );
      return;
    }
    this.logger.error(
      `Transcode job ${job.id} for video ${job.data.videoId} failed: ${reason}`,
    );
    await this.transcodeService.markFailed(job.data.videoId, reason);
    await job.updateData({
      ...job.data,
      status: VideoStatus.FAILED,
      failureReason: reason,
    } as TranscodeJobData);
  }
}
