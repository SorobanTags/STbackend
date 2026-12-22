import {
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { DataExportJobStatus } from '@prisma/client';
import { DataExportService } from './data-export.service';
import { PrismaService } from '../../common/prisma/prisma.service';

const EXPORT_SECTIONS = [
  'enrollments',
  'lessonProgress',
  'certificates',
  'reviews',
  'wishlistItems',
  'notifications',
  'referralRewards',
  'invoices',
  'disputes',
  'payoutRequests',
] as const;

function buildPrismaMock(): { delegates: Record<string, jest.Mock>; prisma: any } {
  const delegates: Record<string, jest.Mock> = {};
  for (const section of EXPORT_SECTIONS) {
    delegates[section] = jest.fn().mockResolvedValue([]);
  }

  const dataExportJob = {
    findFirst: jest.fn().mockResolvedValue(null),
    findUnique: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    findMany: jest.fn().mockResolvedValue([]),
  };

  const user = {
    findUnique: jest.fn(),
  };

  return {
    delegates,
    prisma: {
      dataExportJob,
      user,
      enrollment: { findMany: delegates.enrollments },
      lessonProgress: { findMany: delegates.lessonProgress },
      certificate: { findMany: delegates.certificates },
      courseReview: { findMany: delegates.reviews },
      wishlistItem: { findMany: delegates.wishlistItems },
      notification: { findMany: delegates.notifications },
      referralReward: { findMany: delegates.referralRewards },
      invoice: { findMany: delegates.invoices },
      dispute: { findMany: delegates.disputes },
      payout: { findMany: delegates.payoutRequests },
    } as unknown as PrismaService,
  };
}

describe('DataExportService', () => {
  let service: DataExportService;
  let prismaMock: ReturnType<typeof buildPrismaMock>;

  const USER_A = 'user-a';
  const USER_B = 'user-b';
  const NOW = new Date('2024-06-01T12:00:00.000Z');

  const createdJob = (overrides: Record<string, unknown> = {}) => ({
    id: 'job-1',
    userId: USER_A,
    status: DataExportJobStatus.PENDING,
    requestedAt: NOW,
    ...overrides,
  });

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    prismaMock = buildPrismaMock();
    prismaMock.prisma.user.findUnique.mockResolvedValue({
      id: USER_A,
      name: 'Alice',
      email: 'alice@example.com',
      isBanned: false,
    });
    prismaMock.prisma.dataExportJob.create.mockResolvedValue(createdJob());
    prismaMock.prisma.dataExportJob.findUnique.mockResolvedValue(createdJob());
    prismaMock.prisma.dataExportJob.update.mockResolvedValue(
      createdJob({ status: DataExportJobStatus.COMPLETED, completedAt: NOW }),
    );
    service = new DataExportService(prismaMock.prisma);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  describe('requestExport cooldown', () => {
    it('rejects a second request inside the COOLDOWN_HOURS window', async () => {
      await service.requestExport(USER_A);
      prismaMock.prisma.dataExportJob.findFirst.mockResolvedValueOnce({
        id: 'job-1',
        userId: USER_A,
        status: DataExportJobStatus.COMPLETED,
        requestedAt: new Date(NOW.getTime() - 60 * 60 * 1000),
      });

      await expect(service.requestExport(USER_A)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('rejects when an export is already in flight', async () => {
      prismaMock.prisma.dataExportJob.findFirst.mockResolvedValueOnce(
        createdJob({ status: DataExportJobStatus.PROCESSING }),
      );

      await expect(service.requestExport(USER_A)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prismaMock.prisma.dataExportJob.create).not.toHaveBeenCalled();
    });
  });

  describe('downloadExport retention', () => {
    it('rejects an expired job and marks it expired', async () => {
      const expired = new Date(NOW.getTime() - 8 * 24 * 60 * 60 * 1000);
      prismaMock.prisma.dataExportJob.findFirst.mockResolvedValueOnce({
        id: 'job-old',
        userId: USER_A,
        status: DataExportJobStatus.COMPLETED,
        expiresAt: expired,
        completedAt: expired,
        payload: { data: {} },
      });
      prismaMock.prisma.dataExportJob.update.mockResolvedValueOnce({});

      await expect(service.downloadExport(USER_A, 'job-old')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prismaMock.prisma.dataExportJob.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: DataExportJobStatus.EXPIRED }),
        }),
      );
    });
  });

  describe('cross-user access', () => {
    it('does not let another user read the job status', async () => {
      prismaMock.prisma.dataExportJob.findFirst.mockResolvedValueOnce(null);

      await expect(service.getExportStatus(USER_B, 'job-a')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('does not let another user download the job', async () => {
      prismaMock.prisma.dataExportJob.findFirst.mockResolvedValueOnce(null);

      await expect(service.downloadExport(USER_B, 'job-a')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('EXPORT_SECTIONS fan-out', () => {
    it('invokes every delegate exactly once for a completed export', async () => {
      await service.requestExport(USER_A);

      for (const section of EXPORT_SECTIONS) {
        expect(prismaMock.delegates[section]).toHaveBeenCalledTimes(1);
      }
    });
  });
});
