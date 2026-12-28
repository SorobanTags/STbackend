import {
  Injectable, NotFoundException, ForbiddenException, Logger,
} from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { StellarService } from '../../common/stellar/stellar.service';
import { StellarIntegrationError } from '../../common/stellar/stellar-errors';
import { NotificationsService } from '../notifications/notifications.service';
import { ExamsService } from '../exams/exams.service';
import { NotificationType } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';
import { Queue } from 'bullmq';
import { InjectQueue } from '@nestjs/bullmq';
import { CERTIFICATE_PDF_QUEUE, CERTIFICATE_PDF_JOB } from '../../common/queue/queue.constants';

@Injectable()
export class CertificatesService {
  private readonly logger = new Logger(CertificatesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stellar: StellarService,
    private readonly notifications: NotificationsService,
    private readonly examsService: ExamsService,
    @InjectQueue(CERTIFICATE_PDF_QUEUE) private readonly pdfQueue: Queue,
  ) {}

  /**
   * Issue a certificate for a student who has completed a course.
   *
   * Flow:
   *  1. Verify the student's enrollment is COMPLETED (100% progress)
   *  2. Verify student passed the required certification exam (if one exists)
   *  3. Verify no certificate already exists
   *  4. Store the certificate record in the DB
   *  5. Generate and store the PDF certificate
   *  6. The frontend/admin wallet then calls issue_certificate() on-chain
   *     and sends back the txHash to update the DB record
   *  7. Notify the student
   */
  async issue(adminId: string, studentId: string, courseId: string): Promise<any> {
    // Verify enrollment exists and is completed
    const enrollment = await this.prisma.enrollment.findUnique({
      where: { studentId_courseId: { studentId, courseId } },
      include: { course: true, student: true },
    });

    if (!enrollment) throw new NotFoundException('Enrollment not found');
    if (enrollment.status !== 'COMPLETED') {
      throw new ForbiddenException('Student has not completed this course yet');
    }

    // Verify certification exam has been passed (if exam exists)
    const passedExam = await this.examsService.hasPassedExam(studentId, courseId);
    if (!passedExam) {
      throw new ForbiddenException('Student has not passed the required certification exam for this course');
    }

    // Generate a unique certificate ID
    const certificateId = `CERT-${uuidv4().replace(/-/g, '').slice(0, 12).toUpperCase()}`;

    // Lock the enrollment row so concurrent requests are serialized: the second
    // one waits, then sees the first one's certificate. The status is re-read
    // under the lock in case the enrollment was refunded in the meantime.
    const certificate = await this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ status: string }[]>`
        SELECT "status"::text AS "status" FROM "enrollments"
        WHERE "id" = ${enrollment.id} FOR UPDATE`;
      if (locked?.status !== 'COMPLETED') {
        throw new ForbiddenException('Student has not completed this course yet');
      }

      const existing = await tx.certificate.findFirst({ where: { studentId, courseId } });
      if (existing) throw new ForbiddenException('Certificate already issued for this enrollment');

      return tx.certificate.create({
        data: {
          id:                certificateId,
          studentId,
          courseId,
          courseTitle:       enrollment.course.title,
          instructorAddress: enrollment.course.instructorAddress,
        },
        include: { student: true, course: true },
      });
    });

    // Durable processing is handled by the BullMQ worker, not the HTTP request.
    // A deterministic job id prevents duplicate PDF jobs on repeated calls.
    // Queued only after commit, so the worker always finds the record.
    try {
      await this.pdfQueue.add(
        CERTIFICATE_PDF_JOB,
        { certificateId },
        { jobId: certificateId, attempts: 5, backoff: { type: 'exponential', delay: 5000 } },
      );
    } catch (error) {
      // Without a job the PDF would never be rendered, and the leftover record
      // would block every retry. The ID has not been returned to anyone yet.
      await this.prisma.certificate.delete({ where: { id: certificateId } });
      throw error;
    }

    this.logger.log(`Certificate issued: ${certificateId} for student ${studentId}, PDF generation queued`);

    await this.notifications.notifyUser(
      studentId,
      NotificationType.CERTIFICATE_ISSUED,
      '🎓 Certificate Issued!',
      `Congratulations! Your certificate for "${enrollment.course.title}" has been issued.`,
      { certificateId, courseId },
    );

    return { ...certificate, pdfStatus: 'queued' };
  }

  /** Update the txHash after the admin wallet submits issue_certificate() on-chain */
  async updateTxHash(certificateId: string, txHash: string) {
    return this.prisma.certificate.update({
      where: { id: certificateId },
      data: { txHash },
    });
  }

  async findByStudent(studentId: string) {
    return this.prisma.certificate.findMany({
      where: { studentId },
      include: { course: { include: { instructor: { select: { name: true } } } } },
      orderBy: { issuedAt: 'desc' },
    });
  }

  async findById(certificateId: string) {
    const cert = await this.prisma.certificate.findUnique({
      where: { id: certificateId },
      include: {
        student: { select: { id: true, name: true, stellarAddress: true } },
        course:  { include: { instructor: { select: { name: true, stellarAddress: true } } } },
        revokedBy: { select: { id: true, name: true, email: true } },
      },
    });
    if (!cert) throw new NotFoundException('Certificate not found');
    return cert;
  }

  /**
   * Public verification endpoint — checks both DB and on-chain state.
   *
   * Returns a distinct state for each outcome:
   *  - VALID:       certificate exists, is not revoked/fraud-held, and is valid on-chain
   *  - REVOKED:     certificate exists but has been revoked (410 Gone)
   *  - FRAUD_HELD:  certificate exists but is flagged as fraud-held (410 Gone)
   *  - NOT_FOUND:   certificate does not exist (404)
   */
  async verify(certificateId: string) {
    const cert = await this.findById(certificateId);

    if (cert.isRevoked) {
      return {
        status: 'REVOKED',
        valid: false,
        reason: 'Certificate has been revoked',
        revokedAt: cert.revokedAt ?? null,
        revokeReason: cert.revokeReason ?? null,
        certificate: null,
      };
    }

    if (cert.isFraudHeld) {
      return {
        status: 'FRAUD_HELD',
        valid: false,
        reason: 'Certificate is held pending fraud investigation',
        certificate: null,
      };
    }

    // Cross-check with on-chain state. If the chain can't be reached, say so
    // rather than reporting the certificate as missing (#247).
    let onChainValid: boolean;
    try {
      onChainValid = await this.stellar.verifyCertificateOnChain(certificateId);
    } catch (error) {
      if (!(error instanceof StellarIntegrationError)) throw error;
      return {
        status: 'CHAIN_UNAVAILABLE',
        valid: false,
        reason: 'The certificate could not be checked on-chain right now; please try again shortly',
        retryable: error.retryable,
        certificate: null,
      };
    }
    if (!onChainValid) {
      return {
        status: 'NOT_FOUND_ON_CHAIN',
        valid: false,
        reason: 'Certificate not found or revoked on-chain',
        certificate: null,
      };
    }

    return { status: 'VALID', valid: true, reason: null, certificate: cert };
  }

  async revoke(certificateId: string, adminId: string, reason?: string) {
    const cert = await this.findById(certificateId);
    if (cert.isRevoked) throw new ForbiddenException('Certificate already revoked');

    const updated = await this.prisma.certificate.update({
      where: { id: certificateId },
      data: {
        isRevoked: true,
        revokedById: adminId,
        revokedAt: new Date(),
        revokeReason: reason ?? null,
      },
    });

    await this.notifications.notifyUser(
      cert.studentId,
      NotificationType.CERTIFICATE_REVOKED,
      'Certificate Revoked',
      `Your certificate for "${cert.course?.title ?? 'your course'}" has been revoked.${reason ? ` Reason: ${reason}` : ''}`,
      { certificateId, reason },
    );

    return updated;
  }
}
