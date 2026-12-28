import { Test, TestingModule } from '@nestjs/testing';
import { CertificatesService } from './certificates.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { StellarService } from '../../common/stellar/stellar.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ExamsService } from '../exams/exams.service';
import { CertificatePdfService } from './certificate-pdf.service';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { CERTIFICATE_PDF_QUEUE } from '../../common/queue/queue.constants';

const mockPrisma = {
  enrollment: {
    findUnique: jest.fn(),
    updateMany: jest.fn(),
  },
  certificate: {
    findFirst:  jest.fn(),
    findUnique: jest.fn(),
    create:     jest.fn(),
    update:     jest.fn(),
    updateMany: jest.fn(),
    findMany:   jest.fn(),
    delete:     jest.fn(),
  },
  user: { findUnique: jest.fn() },
  $queryRaw: jest.fn(),
  $transaction: jest.fn(),
};

const mockStellar = {
  verifyCertificateOnChain: jest.fn().mockResolvedValue(true),
};

const mockNotifications = {
  notifyUser: jest.fn().mockResolvedValue({}),
};

const mockExams = {
  hasPassedExam: jest.fn().mockResolvedValue(true),
};

const mockPdfService = {
  renderForCategory: jest.fn().mockResolvedValue(Buffer.from('pdf')),
};

const mockPdfQueue = {
  add: jest.fn().mockResolvedValue({}),
};

const MOCK_ENROLLMENT = {
  id:             'enroll-1',
  studentId:      'student-1',
  courseId:       'COURSE-TAILORING-001',
  status:         'COMPLETED',
  progressPercent:100,
  amountPaid:     50,
  student:        { id: 'student-1', name: 'Jane', email: 'jane@test.com', stellarAddress: 'GABC' },
  course:         { id: 'COURSE-TAILORING-001', title: 'Professional Tailoring', instructorAddress: 'GXYZ' },
};

describe('CertificatesService', () => {
  let service: CertificatesService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CertificatesService,
        { provide: PrismaService,        useValue: mockPrisma },
        { provide: StellarService,       useValue: mockStellar },
        { provide: NotificationsService, useValue: mockNotifications },
        { provide: ExamsService,         useValue: mockExams },
        { provide: CertificatePdfService, useValue: mockPdfService },
        { provide: getQueueToken(CERTIFICATE_PDF_QUEUE), useValue: mockPdfQueue },
      ],
    }).compile();

    service = module.get<CertificatesService>(CertificatesService);
    jest.clearAllMocks();
    mockPrisma.$transaction.mockImplementation((fn: any) => fn(mockPrisma));
    mockPrisma.$queryRaw.mockResolvedValue([{ status: 'COMPLETED' }]);
  });

  describe('issue()', () => {
    it('locks the enrollment before checking for a certificate (issue #214)', async () => {
      mockPrisma.enrollment.findUnique.mockResolvedValue(MOCK_ENROLLMENT);
      mockPrisma.certificate.findFirst.mockResolvedValue(null);
      mockPrisma.certificate.create.mockResolvedValue({ id: 'CERT-1' });

      await service.issue('admin-1', 'student-1', 'COURSE-TAILORING-001');

      expect(mockPrisma.$queryRaw.mock.calls[0][0].join('?')).toContain('FOR UPDATE');
      expect(mockPrisma.$queryRaw.mock.invocationCallOrder[0])
        .toBeLessThan(mockPrisma.certificate.findFirst.mock.invocationCallOrder[0]);
    });

    it('rejects if the enrollment stopped being COMPLETED before the lock', async () => {
      mockPrisma.enrollment.findUnique.mockResolvedValue(MOCK_ENROLLMENT);
      mockPrisma.$queryRaw.mockResolvedValue([{ status: 'REFUNDED' }]);

      await expect(service.issue('admin-1', 'student-1', 'COURSE-TAILORING-001'))
        .rejects.toThrow(ForbiddenException);
      expect(mockPrisma.certificate.create).not.toHaveBeenCalled();
    });

    it('removes the certificate when the PDF job cannot be queued, so it can be retried', async () => {
      mockPrisma.enrollment.findUnique.mockResolvedValue(MOCK_ENROLLMENT);
      mockPrisma.certificate.findFirst.mockResolvedValue(null);
      mockPrisma.certificate.create.mockResolvedValue({ id: 'CERT-1' });
      mockPdfQueue.add.mockRejectedValueOnce(new Error('redis down'));

      await expect(service.issue('admin-1', 'student-1', 'COURSE-TAILORING-001'))
        .rejects.toThrow('redis down');
      expect(mockPrisma.certificate.delete).toHaveBeenCalledTimes(1);
      expect(mockNotifications.notifyUser).not.toHaveBeenCalled();
    });

    it('issues a certificate for a completed enrollment', async () => {
      mockPrisma.enrollment.findUnique.mockResolvedValue(MOCK_ENROLLMENT);
      mockPrisma.certificate.findFirst.mockResolvedValue(null);
      mockPrisma.certificate.create.mockResolvedValue({
        id:              'CERT-ABC123',
        studentId:       'student-1',
        courseId:        'COURSE-TAILORING-001',
        courseTitle:     'Professional Tailoring',
        instructorAddress:'GXYZ',
        isRevoked:       false,
        issuedAt:        new Date(),
        student:         MOCK_ENROLLMENT.student,
        course:          MOCK_ENROLLMENT.course,
      });
      mockPrisma.certificate.update.mockResolvedValue({
        courseTitle: 'Professional Tailoring',
      });

      const result = await service.issue('admin-1', 'student-1', 'COURSE-TAILORING-001');
      expect(result.courseTitle).toBe('Professional Tailoring');
      expect(mockNotifications.notifyUser).toHaveBeenCalledTimes(1);
    });

    it('throws ForbiddenException if course not completed', async () => {
      mockPrisma.enrollment.findUnique.mockResolvedValue({
        ...MOCK_ENROLLMENT,
        status: 'ACTIVE',
        progressPercent: 60,
      });
      await expect(service.issue('admin-1', 'student-1', 'COURSE-TAILORING-001'))
        .rejects.toThrow(ForbiddenException);
    });

    it('throws ForbiddenException if certificate already issued', async () => {
      mockPrisma.enrollment.findUnique.mockResolvedValue(MOCK_ENROLLMENT);
      mockPrisma.certificate.findFirst.mockResolvedValue({ id: 'CERT-EXISTS' });
      await expect(service.issue('admin-1', 'student-1', 'COURSE-TAILORING-001'))
        .rejects.toThrow(ForbiddenException);
    });

    it('throws NotFoundException if enrollment not found', async () => {
      mockPrisma.enrollment.findUnique.mockResolvedValue(null);
      await expect(service.issue('admin-1', 'student-1', 'MISSING-COURSE'))
        .rejects.toThrow(NotFoundException);
    });
  });

  describe('verify()', () => {
    it('returns valid=true for a valid certificate', async () => {
      mockPrisma.certificate.findUnique.mockResolvedValue({
        id: 'CERT-ABC123',
        isRevoked: false,
        student: { name: 'Jane', stellarAddress: 'GABC' },
        course:  { title: 'Professional Tailoring', instructor: { name: 'John' } },
      });
      mockStellar.verifyCertificateOnChain.mockResolvedValue(true);

      const result = await service.verify('CERT-ABC123');
      expect(result.valid).toBe(true);
      expect(result.certificate).not.toBeNull();
    });

    it('returns valid=false for a revoked certificate', async () => {
      mockPrisma.certificate.findUnique.mockResolvedValue({
        id: 'CERT-REVOKED',
        isRevoked: true,
        student: { name: 'Jane', stellarAddress: 'GABC' },
        course:  { title: 'Baking', instructor: { name: 'Chef' } },
      });

      const result = await service.verify('CERT-REVOKED');
      expect(result.valid).toBe(false);
      expect(result.reason).toContain('revoked');
    });

    it('returns valid=false if not found on-chain', async () => {
      mockPrisma.certificate.findUnique.mockResolvedValue({
        id: 'CERT-NO-CHAIN',
        isRevoked: false,
        student: { name: 'Jane', stellarAddress: 'GABC' },
        course:  { title: 'Makeup', instructor: { name: 'MUA' } },
      });
      mockStellar.verifyCertificateOnChain.mockResolvedValue(false);

      const result = await service.verify('CERT-NO-CHAIN');
      expect(result.valid).toBe(false);
    });
  });

  describe('revoke()', () => {
    it('revokes a valid certificate and records audit trail and sends notification', async () => {
      mockPrisma.certificate.findUnique.mockResolvedValue({
        id: 'CERT-ABC123',
        studentId: 'student-1',
        isRevoked: false,
        student: { id: 'student-1', name: 'Jane', stellarAddress: 'GABC' },
        course:  { title: 'Tailoring', instructor: { name: 'John' } },
      });
      mockPrisma.certificate.update.mockResolvedValue({
        id: 'CERT-ABC123',
        isRevoked: true,
        revokedById: 'admin-1',
        revokeReason: 'Fraudulent activity',
      });

      const result = await service.revoke('CERT-ABC123', 'admin-1', 'Fraudulent activity');
      expect(result.isRevoked).toBe(true);
      expect(mockPrisma.certificate.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'CERT-ABC123' },
          data: expect.objectContaining({
            isRevoked: true,
            revokedById: 'admin-1',
            revokeReason: 'Fraudulent activity',
          }),
        }),
      );
      expect(mockNotifications.notifyUser).toHaveBeenCalledWith(
        'student-1',
        'CERTIFICATE_REVOKED',
        'Certificate Revoked',
        expect.stringContaining('Fraudulent activity'),
        { certificateId: 'CERT-ABC123', reason: 'Fraudulent activity' },
      );
    });

    it('throws ForbiddenException if already revoked', async () => {
      mockPrisma.certificate.findUnique.mockResolvedValue({
        id: 'CERT-ALREADY',
        studentId: 'student-1',
        isRevoked: true,
        student: { name: 'Jane', stellarAddress: 'GABC' },
        course:  { title: 'Tailoring', instructor: { name: 'John' } },
      });
      await expect(service.revoke('CERT-ALREADY', 'admin-1'))
        .rejects.toThrow(ForbiddenException);
    });
  });
});
