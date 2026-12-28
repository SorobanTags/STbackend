import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { NotificationType } from '@prisma/client';
import { NOTIFICATION_EMAIL_JOB_OPTIONS, QueueService } from './queue.service';
import {
  CERTIFICATE_PDF_QUEUE,
  FILE_PROCESSING_QUEUE,
  NOTIFICATION_EMAIL_QUEUE,
} from './queue.constants';

const makeQueue = (name: string) => ({
  name,
  add: jest.fn(),
  getJob: jest.fn(),
  getFailed: jest.fn().mockResolvedValue([]),
  getJobCounts: jest.fn().mockResolvedValue({}),
});

describe('QueueService', () => {
  let service: QueueService;
  let emailQueue: ReturnType<typeof makeQueue>;
  let pdfQueue: ReturnType<typeof makeQueue>;
  let fileQueue: ReturnType<typeof makeQueue>;

  beforeEach(async () => {
    emailQueue = makeQueue(NOTIFICATION_EMAIL_QUEUE);
    pdfQueue = makeQueue(CERTIFICATE_PDF_QUEUE);
    fileQueue = makeQueue(FILE_PROCESSING_QUEUE);

    const moduleRef = await Test.createTestingModule({
      providers: [
        QueueService,
        { provide: getQueueToken(NOTIFICATION_EMAIL_QUEUE), useValue: emailQueue },
        { provide: getQueueToken(CERTIFICATE_PDF_QUEUE), useValue: pdfQueue },
        { provide: getQueueToken(FILE_PROCESSING_QUEUE), useValue: fileQueue },
      ],
    }).compile();

    service = moduleRef.get(QueueService);
  });

  describe('getJobStatus', () => {
    const job = (userId: string) => ({
      id: '1',
      data: { userId },
      progress: 40,
      attemptsMade: 1,
      returnvalue: undefined,
      failedReason: undefined,
      getState: jest.fn().mockResolvedValue('active'),
    });

    it("returns the status of the caller's job", async () => {
      emailQueue.getJob.mockResolvedValue(job('user-1'));

      await expect(service.getJobStatus('1', 'user-1')).resolves.toEqual({
        id: '1',
        queue: NOTIFICATION_EMAIL_QUEUE,
        status: 'active',
        progress: 40,
        attemptsMade: 1,
        result: undefined,
        failedReason: undefined,
      });
    });

    it("reports another user's job as missing", async () => {
      emailQueue.getJob.mockResolvedValue(job('someone-else'));
      await expect(service.getJobStatus('1', 'user-1')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('looks in the named queue', async () => {
      fileQueue.getJob.mockResolvedValue(job('user-1'));
      await expect(service.getJobStatus('1', 'user-1', FILE_PROCESSING_QUEUE)).resolves.toEqual(
        expect.objectContaining({ queue: FILE_PROCESSING_QUEUE }),
      );
      expect(emailQueue.getJob).not.toHaveBeenCalled();
    });

    it('throws for a missing job or an unknown queue', async () => {
      emailQueue.getJob.mockResolvedValue(undefined);
      await expect(service.getJobStatus('missing', 'user-1')).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.getJobStatus('1', 'user-1', 'unknown-queue')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('enqueueNotificationEmail', () => {
    it('rejects an invalid payload', async () => {
      await expect(service.enqueueNotificationEmail({ to: 'not-an-email' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(emailQueue.add).not.toHaveBeenCalled();
    });

    it('enqueues a validated notification email job', async () => {
      const job = { id: 'job-1', getState: jest.fn().mockResolvedValue('waiting') };
      emailQueue.add.mockResolvedValue(job);

      await expect(
        service.enqueueNotificationEmail({
          userId: 'user-1',
          notificationId: 'notification-1',
          to: 'student@example.com',
          subject: 'Welcome',
          text: 'Welcome to SorobanLard',
          type: NotificationType.COURSE_APPROVED,
        }),
      ).resolves.toEqual({ id: 'job-1', status: 'waiting' });
      expect(emailQueue.add).toHaveBeenCalledWith(
        'send-notification-email',
        expect.objectContaining({ to: 'student@example.com' }),
        NOTIFICATION_EMAIL_JOB_OPTIONS,
      );
    });
  });

  describe('dead-letter jobs', () => {
    const failed = (id: string, finishedOn: number) => ({
      id, name: 'process-file', attemptsMade: 5, failedReason: 'boom', finishedOn, data: {},
    });

    it('lists failed jobs of one queue', async () => {
      fileQueue.getFailed.mockResolvedValue([failed('2', 3000)]);

      const jobs = await service.listFailedJobs(FILE_PROCESSING_QUEUE);

      expect(jobs).toEqual([expect.objectContaining({ id: '2', queue: FILE_PROCESSING_QUEUE, attemptsMade: 5 })]);
    });

    it('merges every queue, newest first, up to the limit', async () => {
      emailQueue.getFailed.mockResolvedValue([failed('e1', 1000)]);
      fileQueue.getFailed.mockResolvedValue([failed('f1', 3000)]);
      pdfQueue.getFailed.mockResolvedValue([failed('p1', 2000)]);

      const jobs = await service.listDeadLetterJobs(2);

      expect(jobs.map((j) => j.id)).toEqual(['f1', 'p1']);
    });

    it('requeues an exhausted job with a fresh retry budget', async () => {
      const job: any = {
        id: '3',
        attemptsMade: 5,
        data: { to: 'user@example.com' },
        getState: jest.fn().mockResolvedValue('failed'),
        updateData: jest.fn().mockResolvedValue(undefined),
        retry: jest.fn().mockImplementation(async () => {
          job.attemptsMade = 0;
          job.getState.mockResolvedValue('waiting');
        }),
      };
      emailQueue.getJob.mockResolvedValue(job);

      const status = await service.requeueDeadLetterJob(NOTIFICATION_EMAIL_QUEUE, '3');

      expect(job.updateData).toHaveBeenCalledWith(job.data);
      expect(job.retry).toHaveBeenCalledWith('failed');
      expect(status).toEqual(expect.objectContaining({ attemptsMade: 0, status: 'waiting' }));
    });

    it('refuses jobs that are not in the failed set, missing jobs and unknown queues', async () => {
      emailQueue.getJob.mockResolvedValueOnce({ id: '4', getState: jest.fn().mockResolvedValue('completed') });
      await expect(service.requeueDeadLetterJob(NOTIFICATION_EMAIL_QUEUE, '4')).rejects.toBeInstanceOf(NotFoundException);

      emailQueue.getJob.mockResolvedValueOnce(undefined);
      await expect(service.requeueDeadLetterJob(NOTIFICATION_EMAIL_QUEUE, 'x')).rejects.toBeInstanceOf(NotFoundException);

      await expect(service.requeueDeadLetterJobByName('unknown-queue', '1')).rejects.toBeInstanceOf(NotFoundException);
    });
  });
  });

  describe('hasQueue', () => {
    it('knows the managed queues', () => {
      expect(service.hasQueue(NOTIFICATION_EMAIL_QUEUE)).toBe(true);
      expect(service.hasQueue(FILE_PROCESSING_QUEUE)).toBe(true);
      expect(service.hasQueue('unknown-queue')).toBe(false);
    });
  });

  describe('getQueueMetrics', () => {
    it('reports every queue with totals and failure rate', async () => {
      emailQueue.getJobCounts.mockResolvedValue({ active: 2, waiting: 3, delayed: 4, completed: 6, failed: 2, paused: 1 });
      fileQueue.getJobCounts.mockResolvedValue({ failed: 5 });

      const report = await service.getQueueMetrics();

      expect(report.queues.map((q) => q.queue)).toEqual([
        NOTIFICATION_EMAIL_QUEUE,
        CERTIFICATE_PDF_QUEUE,
        FILE_PROCESSING_QUEUE,
      ]);
      expect(report.queues[0]).toEqual(expect.objectContaining({ total: 18, failureRate: 0.25 }));
      expect(report.queues[1]).toEqual(expect.objectContaining({ total: 0, failureRate: 0 }));
      expect(report.queues[2]).toEqual(expect.objectContaining({ total: 5, failureRate: 1 }));
    });
  });

  describe('requeueDeadLetterJobByName', () => {
    it('throws NotFoundException for an unregistered queue', async () => {
      await expect(service.requeueDeadLetterJobByName('unknown-queue', 'job-1')).rejects.toThrow(NotFoundException);
    });
  });
    });
  });
});
