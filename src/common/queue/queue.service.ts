import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Job, JobsOptions, Queue } from 'bullmq';
import { plainToInstance } from 'class-transformer';
import { IsEmail, IsEnum, IsNotEmpty, IsOptional, IsString, MaxLength, validateSync } from 'class-validator';
import { NotificationType } from '@prisma/client';
import {
  CERTIFICATE_PDF_QUEUE,
  FILE_PROCESSING_QUEUE,
  NOTIFICATION_EMAIL_JOB,
  NOTIFICATION_EMAIL_QUEUE,
} from './queue.constants';

export class NotificationEmailJobData {
  @IsString()
  @IsNotEmpty()
  userId: string;

  @IsString()
  @IsNotEmpty()
  notificationId: string;

  @IsEmail()
  to: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  subject: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(10000)
  text: string;

  @IsEnum(NotificationType)
  type: NotificationType;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  correlationId?: string;
}

export interface QueueJobStatus {
  id: string;
  queue: string;
  status: string;
  progress: number | object;
  attemptsMade: number;
  result: unknown;
  failedReason?: string;
}

/**
 * Snapshot of a queue's job counts and derived metrics.
 *
 * - `total` is the sum of all counted states:
 *   `active + waiting + delayed + completed + failed + paused`.
 * - `failureRate` is `failed / (completed + failed)`, i.e. the share of
 *   finished jobs that failed. It is `0` when there are no finished jobs
 *   (`completed + failed === 0`).
 */
export interface QueueMetrics {
  queue: string;
  active: number;
  waiting: number;
  delayed: number;
  completed: number;
  failed: number;
  paused: number;
  total: number;
  failureRate: number;
}

export interface QueueMetricsReport {
  generatedAt: string;
  queues: QueueMetrics[];
}

export interface DeadLetterJob {
  id: string;
  queue: string;
  name: string;
  attemptsMade: number;
  failedReason?: string;
  failedAt?: string;
  data: unknown;
}

/**
 * Explicit retry policy applied to every job added to the notification email
 * queue. Jobs are retried with exponential backoff and, once all attempts are
 * exhausted, remain in the queue's `failed` set as the dead-letter store.
 */
export const NOTIFICATION_EMAIL_JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: {
    type: 'exponential',
    delay: 5_000,
  },
  removeOnComplete: { age: 24 * 60 * 60, count: 1_000 },
  removeOnFail: false,
};

/**
 * One place to inspect and recover the app's BullMQ queues (#207).
 *
 * The notification email, certificate PDF and file processing queues are
 * registered here. Jobs that exhaust their retries stay in each queue's
 * `failed` set, which acts as the dead-letter store.
 */
@Injectable()
export class QueueService {
  private readonly queues: Map<string, Queue>;

  constructor(
    @InjectQueue(NOTIFICATION_EMAIL_QUEUE)
    private readonly notificationEmailQueue: Queue<NotificationEmailJobData>,
    @InjectQueue(CERTIFICATE_PDF_QUEUE)
    certificatePdfQueue: Queue,
    @InjectQueue(FILE_PROCESSING_QUEUE)
    fileProcessingQueue: Queue,
  ) {
    this.queues = new Map<string, Queue>([
      [NOTIFICATION_EMAIL_QUEUE, notificationEmailQueue as Queue],
      [CERTIFICATE_PDF_QUEUE, certificatePdfQueue],
      [FILE_PROCESSING_QUEUE, fileProcessingQueue],
    ]);
  }

  hasQueue(name: string): boolean {
    return this.queues.has(name);
  }

  private getQueue(name: string): Queue {
    const queue = this.queues.get(name);
    if (!queue) throw new NotFoundException('Queue not found');
    return queue;
  }

  async enqueueNotificationEmail(payload: unknown, correlationId?: string) {
    const data = plainToInstance(NotificationEmailJobData, payload);
    const errors = validateSync(data, {
      whitelist: true,
      forbidNonWhitelisted: true,
      forbidUnknownValues: true,
    });
    if (errors.length) {
      throw new BadRequestException('Invalid notification email job payload');
    }

    if (correlationId && !data.correlationId) {
      data.correlationId = correlationId;
    }

    const job = await this.notificationEmailQueue.add(
      NOTIFICATION_EMAIL_JOB,
      data,
      NOTIFICATION_EMAIL_JOB_OPTIONS,
    );
    return { id: job.id as string, status: await job.getState() };
  }

  /**
   * Status of a job the caller owns. Jobs whose `data.userId` belongs to
   * someone else are reported as missing, not forbidden, so ids can't be probed.
   */
  async getJobStatus(
    jobId: string,
    userId: string,
    queueName: string = NOTIFICATION_EMAIL_QUEUE,
  ): Promise<QueueJobStatus> {
    const job = await this.getQueue(queueName).getJob(jobId);
    if (!job || job.data?.userId !== userId) {
      throw new NotFoundException('Job not found');
    }
    return this.toStatus(queueName, job, await job.getState());
  }

  async getQueueMetrics(): Promise<QueueMetricsReport> {
    const metrics = await Promise.all(
      [...this.queues.values()].map((queue) => this.collectQueueMetrics(queue)),
    );
    return { generatedAt: new Date().toISOString(), queues: metrics };
  }

  /** Failed (dead-letter) jobs of one queue. */
  async listFailedJobs(queueName: string, limit = 50): Promise<DeadLetterJob[]> {
    const jobs = await this.getQueue(queueName).getFailed(0, Math.max(1, limit) - 1);
    return jobs.map((job) => this.toDeadLetterJob(queueName, job));
  }

  /** Failed jobs across every managed queue, newest first. */
  async listDeadLetterJobs(limit = 50): Promise<DeadLetterJob[]> {
    const perQueue = await Promise.all(
      [...this.queues.keys()].map((name) => this.listFailedJobs(name, limit)),
    );
    return perQueue
      .flat()
      .sort((a, b) => (b.failedAt ?? '').localeCompare(a.failedAt ?? ''))
      .slice(0, limit);
  }

  async requeueDeadLetterJobByName(queueName: string, jobId: string): Promise<QueueJobStatus> {
    return this.requeueDeadLetterJob(queueName, jobId);
  }

  /**
   * Requeue a job that exhausted its retries. `retry('failed')` resets
   * attemptsMade, so the job gets its full retry budget again.
   */
  async requeueDeadLetterJob(queueName: string, jobId: string): Promise<QueueJobStatus> {
    const job = await this.getQueue(queueName).getJob(jobId);
    if (!job) throw new NotFoundException('Job not found');

    const state = await job.getState();
    if (state !== 'failed') {
      throw new NotFoundException(`Job ${jobId} is not in the failed set (state: ${state})`);
    }

    // Re-save the payload so any corrupted progress/metadata is cleared before the retry.
    await job.updateData(job.data);
    await job.retry('failed');
    return this.toStatus(queueName, job, await job.getState());
  }

  private toStatus(queueName: string, job: Job, state: string): QueueJobStatus {
    return {
      id: job.id as string,
      queue: queueName,
      status: state,
      progress: job.progress as number | object,
      attemptsMade: job.attemptsMade,
      result: job.returnvalue,
      failedReason: job.failedReason,
    };
  }

  private toDeadLetterJob(queueName: string, job: Job): DeadLetterJob {
    return {
      id: job.id as string,
      queue: queueName,
      name: job.name,
      attemptsMade: job.attemptsMade,
      failedReason: job.failedReason,
      failedAt: job.finishedOn ? new Date(job.finishedOn).toISOString() : undefined,
      data: job.data,
    };
  }

  private async collectQueueMetrics(queue: Queue): Promise<QueueMetrics> {
    const counts = await queue.getJobCounts(
      'active',
      'waiting',
      'delayed',
      'completed',
      'failed',
      'paused',
    );

    const active = counts.active ?? 0;
    const waiting = counts.waiting ?? 0;
    const delayed = counts.delayed ?? 0;
    const completed = counts.completed ?? 0;
    const failed = counts.failed ?? 0;
    const paused = counts.paused ?? 0;
    const total = active + waiting + delayed + completed + failed + paused;
    const finished = completed + failed;

    return {
      queue: queue.name,
      active,
      waiting,
      delayed,
      completed,
      failed,
      paused,
      total,
      failureRate: finished > 0 ? failed / finished : 0,
    };
  }
}
