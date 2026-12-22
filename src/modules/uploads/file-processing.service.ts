// file-processing.service.ts — issue #207: queue uploads for background processing
//
// Upload request: validate → write to UPLOAD_DIR/.pending (never served) →
// create an uploaded_files row → enqueue → 202. The worker then scans it for
// malware, checksums it, reads image dimensions and moves it to its public
// location. Large uploads no longer hold the request open while ClamAV runs.
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { Job, Queue } from 'bullmq';
import { UploadedFileStatus } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaService } from '../../common/prisma/prisma.service';
import {
  FILE_PROCESSING_JOB,
  FILE_PROCESSING_JOB_OPTIONS,
  FILE_PROCESSING_QUEUE,
} from '../../common/queue/queue.constants';
import { CdnService } from './cdn.service';
import { VirusScanService } from './virus-scan.service';
import { readImageDimensions } from './image-metadata';

export interface FileProcessingJobData {
  fileId: string;
  /** Owner, so QueueService.getJobStatus can enforce ownership. */
  userId: string;
}

export const PROCESSABLE_MIME_TYPES: Record<string, string[]> = {
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
  'image/gif': ['.gif'],
  'application/pdf': ['.pdf'],
  'text/plain': ['.txt'],
  'application/zip': ['.zip'],
};

/** Subfolders a client may upload into. */
export const UPLOAD_SUBFOLDERS = ['resources', 'thumbnails', 'avatars', 'attachments'] as const;

const PENDING_DIR = '.pending';

@Injectable()
export class FileProcessingService {
  private readonly logger = new Logger(FileProcessingService.name);
  private readonly uploadDir: string;
  private readonly maxBytes: number;

  constructor(
    @InjectQueue(FILE_PROCESSING_QUEUE) private readonly queue: Queue<FileProcessingJobData>,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly cdn: CdnService,
  ) {
    this.uploadDir = this.config.get<string>('UPLOAD_DIR', './uploads');
    this.maxBytes = Number(this.config.get<string>('MAX_FILE_SIZE_MB', '25')) * 1024 * 1024;
  }

  async submit(file: Express.Multer.File | undefined, ownerId: string, subfolder: string) {
    if (!file) throw new BadRequestException('No file provided');
    if (!(UPLOAD_SUBFOLDERS as readonly string[]).includes(subfolder)) {
      throw new BadRequestException(`folder must be one of: ${UPLOAD_SUBFOLDERS.join(', ')}`);
    }
    if (file.size > this.maxBytes) {
      throw new BadRequestException(`File exceeds ${this.maxBytes / 1024 / 1024} MB`);
    }
    const ext = path.extname(file.originalname).toLowerCase();
    const allowedExts = PROCESSABLE_MIME_TYPES[file.mimetype];
    if (!allowedExts || !allowedExts.includes(ext)) {
      throw new BadRequestException(`Unsupported file type ${file.mimetype} (${ext || 'no extension'})`);
    }

    const id = randomUUID();
    const pendingDir = path.join(this.uploadDir, PENDING_DIR);
    fs.mkdirSync(pendingDir, { recursive: true });
    const pendingPath = path.join(pendingDir, `${id}${ext}`);
    await fs.promises.writeFile(pendingPath, file.buffer);

    await this.prisma.uploadedFile.create({
      data: {
        id,
        ownerId,
        originalName: file.originalname.slice(0, 255),
        mimeType: file.mimetype,
        sizeBytes: file.size,
        subfolder,
        pendingPath,
      },
    });
    const job = await this.queue.add(FILE_PROCESSING_JOB, { fileId: id, userId: ownerId }, FILE_PROCESSING_JOB_OPTIONS);
    await this.prisma.uploadedFile.update({ where: { id }, data: { queueJobId: String(job.id) } });

    this.logger.log(`Queued file ${id} (${file.mimetype}, ${file.size} bytes) for ${ownerId}`);
    return { fileId: id, jobId: String(job.id), status: UploadedFileStatus.PENDING };
  }

  /** Owner (or admin) view of an upload; READY files include delivery URLs. */
  async getStatus(fileId: string, requesterId: string, isAdmin = false) {
    const file = await this.prisma.uploadedFile.findUnique({ where: { id: fileId } });
    if (!file || (!isAdmin && file.ownerId !== requesterId)) {
      throw new NotFoundException('File not found');
    }
    return {
      fileId: file.id,
      status: file.status,
      originalName: file.originalName,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      sha256: file.sha256,
      width: file.width,
      height: file.height,
      failureReason: file.failureReason,
      processedAt: file.processedAt,
      delivery: file.status === UploadedFileStatus.READY && file.originUrl
        ? this.cdn.attachCdnUrls(file.originUrl, { visibility: 'public' })
        : null,
    };
  }

  get rootDir(): string {
    return this.uploadDir;
  }
}

@Processor(FILE_PROCESSING_QUEUE)
export class FileProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(FileProcessingProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly virusScan: VirusScanService,
    private readonly files: FileProcessingService,
  ) {
    super();
  }

  async process(job: Job<FileProcessingJobData>) {
    const file = await this.prisma.uploadedFile.findUnique({ where: { id: job.data.fileId } });
    if (!file) {
      this.logger.warn(`File ${job.data.fileId} vanished before processing; dropping job ${job.id}`);
      return { skipped: true };
    }
    if (file.status === UploadedFileStatus.READY || file.status === UploadedFileStatus.QUARANTINED) {
      return { skipped: true, status: file.status }; // retried after completion
    }

    await this.prisma.uploadedFile.update({ where: { id: file.id }, data: { status: UploadedFileStatus.PROCESSING } });
    const buffer = await fs.promises.readFile(file.pendingPath);
    await job.updateProgress(20);

    try {
      await this.virusScan.scanFile(file.id, buffer);
    } catch (err) {
      if ((err as Error).message?.includes('Malware')) {
        await fs.promises.rm(file.pendingPath, { force: true });
        await this.prisma.uploadedFile.update({
          where: { id: file.id },
          data: { status: UploadedFileStatus.QUARANTINED, failureReason: 'Malware detected', processedAt: new Date() },
        });
        this.logger.warn(`File ${file.id} quarantined: malware detected`);
        return { status: UploadedFileStatus.QUARANTINED };
      }
      throw err; // scanner error — let BullMQ retry
    }
    await job.updateProgress(60);

    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const dims = file.mimeType.startsWith('image/') ? readImageDimensions(buffer) : null;

    const ext = path.extname(file.pendingPath);
    const finalDir = path.join(this.files.rootDir, file.subfolder);
    await fs.promises.mkdir(finalDir, { recursive: true });
    await fs.promises.rename(file.pendingPath, path.join(finalDir, `${file.id}${ext}`));
    const originUrl = `/uploads/${file.subfolder}/${file.id}${ext}`;

    await this.prisma.uploadedFile.update({
      where: { id: file.id },
      data: {
        status: UploadedFileStatus.READY,
        sha256,
        width: dims?.width ?? null,
        height: dims?.height ?? null,
        originUrl,
        failureReason: null,
        processedAt: new Date(),
      },
    });
    await job.updateProgress(100);
    return { status: UploadedFileStatus.READY, originUrl, sha256 };
  }

  @OnWorkerEvent('failed')
  async onFailed(job: Job<FileProcessingJobData>, error: Error) {
    if (job.attemptsMade < (job.opts?.attempts ?? 1)) return; // will retry
    this.logger.error(`File ${job.data.fileId} failed processing: ${error?.message}`);
    await this.prisma.uploadedFile.updateMany({
      where: { id: job.data.fileId, status: { notIn: [UploadedFileStatus.READY, UploadedFileStatus.QUARANTINED] } },
      data: { status: UploadedFileStatus.FAILED, failureReason: (error?.message ?? 'Processing failed').slice(0, 500) },
    });
  }
}
