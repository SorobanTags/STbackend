import { NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { NotificationType } from '@prisma/client';
import { QueueService, NOTIFICATION_EMAIL_JOB_OPTIONS } from './queue.service';
import {
  CERTIFICATE_PDF_QUEUE,
  NOTIFICATION_EMAIL_QUEUE,
  VIDEO_PROCESSING_QUEUE,
} from './queue.constants';

describe('QueueService', () => {
  const queue = {
    name: 'notification-email',
    add: jest.fn(),
    getJob: jest.fn(),
    getFailed: jest.fn(),
    getJobCounts: jest.fn(),
  };
  let service: QueueService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        QueueService,
        { provide: getQueueToken(NOTIFICATION_EMAIL_QUEUE), useValue: queue },
        { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: { name: 'video-processing' } },
        { provide: getQueueToken(CERTIFICATE_PDF_QUEUE), useValue: { name: 'certificate-pdf' } },
      ],
    }).compile();
    service = moduleRef.get(QueueService);
  });

  it('rejects invalid job payloads before enqueueing', async () => {
    await expect(service.enqueueNotificationEmail({ to: 'not-an-email' })).rejects.toThrow();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('enqueues a validated notification email job', async () => {
    const job = { id: 'job-1', getState: jest.fn().mockResolvedValue('waiting') };
    queue.add.mockResolvedValue(job);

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
    expect(queue.add).toHaveBeenCalledWith(
      'send-notification-email',
      expect.objectContaining({ to: 'student@example.com' }),
      NOTIFICATION_EMAIL_JOB_OPTIONS,
    );
  });

  describe('getJobStatus', () => {
    it('returns status for a job owned by the user', async () => {
      const job = {
        id: 'job-1',
        data: { userId: 'user-1' },
        progress: 50,
        attemptsMade: 1,
        returnvalue: null,
        failedReason: undefined,
        getState: jest.fn().mockResolvedValue('active'),
      };
      queue.getJob.mockResolvedValue(job);

      await expect(service.getJobStatus('job-1', 'user-1')).resolves.toEqual(
        expect.objectContaining({
          id: 'job-1',
          queue: NOTIFICATION_EMAIL_QUEUE,
          status: 'active',
          progress: 50,
          attemptsMade: 1,
        }),
      );
    });

    it('hides jobs belonging to another user', async () => {
      queue.getJob.mockResolvedValue({ data: { userId: 'another-user' } });
      await expect(service.getJobStatus('job-1', 'user-1')).rejects.toThrow(NotFoundException);
    });

    it('throws when the job does not exist', async () => {
      queue.getJob.mockResolvedValue(undefined);
      await expect(service.getJobStatus('missing', 'user-1')).rejects.toThrow(NotFoundException);
    });
  });

  describe('dead-letter jobs', () => {
    it('lists failed jobs', async () => {
      queue.getFailed.mockResolvedValue([
        {
          id: 'job-2',
          name: 'send-notification-email',
          attemptsMade: 5,
          failedReason: 'boom',
          finishedOn: 1000,
          data: { userId: 'user-1' },
        },
      ]);
      await expect(service.listDeadLetterJobs()).resolves.toEqual([
        expect.objectContaining({ id: 'job-2', failedReason: 'boom' }),
      ]);
    });

    it('requeues a failed job', async () => {
      const job = {
        id: 'job-2',
        data: { userId: 'user-1' },
        progress: 0,
        attemptsMade: 5,
        returnvalue: null,
        failedReason: 'boom',
        getState: jest.fn().mockResolvedValueOnce('failed').mockResolvedValueOnce('waiting'),
        retry: jest.fn().mockResolvedValue(undefined),
      };
      queue.getJob.mockResolvedValue(job);

      await expect(service.requeueDeadLetterJob('job-2')).resolves.toEqual(
        expect.objectContaining({ id: 'job-2', status: 'waiting', attemptsMade: 5 }),
      );
      expect(job.retry).toHaveBeenCalledWith('failed');
    });

    it('throws NotFoundException for an unregistered queue', async () => {
      await expect(
        service.requeueDeadLetterJobByName('unknown-queue', 'job-1'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('hasQueue', () => {
    it('returns true for the registered notification email queue', () => {
      expect(service.hasQueue(NOTIFICATION_EMAIL_QUEUE)).toBe(true);
    });

    it('returns false for an unknown queue name', () => {
      expect(service.hasQueue('unknown-queue')).toBe(false);
    });
  });

  describe('getQueueMetrics', () => {
    it('reports counts and failure rate for the notification queue', async () => {
      queue.getJobCounts.mockResolvedValue({
        active: 2,
        waiting: 3,
        delayed: 4,
        completed: 6,
        failed: 2,
        paused: 1,
      });

      await expect(service.getQueueMetrics()).resolves.toEqual({
        generatedAt: expect.any(String),
        queues: [
          {
            queue: 'notification-email',
            active: 2,
            waiting: 3,
            delayed: 4,
            completed: 6,
            failed: 2,
            paused: 1,
            total: 18,
            failureRate: 0.25,
          },
        ],
      });
    });
  });
});
