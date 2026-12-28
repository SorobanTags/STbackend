// refunds.service.ts
import {
  Injectable, NotFoundException, ForbiddenException,
  ConflictException, BadRequestException, Logger,
} from '@nestjs/common';
import { addUtcDays } from '../../common/utils/date.util';
import { PrismaService } from '../../common/prisma/prisma.service';
import { StellarService } from '../../common/stellar/stellar.service';
import { StellarIntegrationError } from '../../common/stellar/stellar-errors';
import { RefundStatus, EnrollmentStatus, UserRole } from '@prisma/client';
import { CreateRefundDto } from './dto/create-refund.dto';
import { ApproveRefundDto } from './dto/approve-refund.dto';
import { RejectRefundDto } from './dto/reject-refund.dto';
import { ProcessRefundDto } from './dto/process-refund.dto';

/** Refund requests must be filed within this many days of enrollment. */
const REFUND_ELIGIBILITY_WINDOW_DAYS = 14;

/** Enrollment statuses that cannot have a refund request filed against them. */
const NON_REFUNDABLE_STATUSES: EnrollmentStatus[] = [
  EnrollmentStatus.PENDING,
  EnrollmentStatus.CANCELLED,
  EnrollmentStatus.EXPIRED,
];

@Injectable()
export class RefundsService {
  private readonly logger = new Logger(RefundsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stellar: StellarService,
  ) {}

  // ----------------------------------------------------------
  // STUDENT — request a refund
  // ----------------------------------------------------------

  async create(studentId: string, dto: CreateRefundDto) {
    const enrollment = await this.prisma.enrollment.findUnique({
      where: { id: dto.enrollmentId },
    });
    if (!enrollment) throw new NotFoundException('Enrollment not found');
    if (enrollment.studentId !== studentId) {
      throw new ForbiddenException('This enrollment does not belong to you');
    }
    if (enrollment.status === EnrollmentStatus.REFUNDED) {
      throw new ConflictException('This enrollment has already been refunded');
    }
    if (NON_REFUNDABLE_STATUSES.includes(enrollment.status)) {
      throw new BadRequestException(
        `Cannot request a refund for an enrollment with status ${enrollment.status}`,
      );
    }

    const existing = await this.prisma.refund.findFirst({
      where: {
        enrollmentId: dto.enrollmentId,
        status: { in: [RefundStatus.PENDING, RefundStatus.APPROVED] },
      },
    });
    if (existing) {
      throw new ConflictException('A refund request is already in progress for this enrollment');
    }

    const windowEnd = addUtcDays(enrollment.enrolledAt, REFUND_ELIGIBILITY_WINDOW_DAYS);
    if (new Date() > windowEnd) {
      throw new BadRequestException(
        `Refund eligibility window (${REFUND_ELIGIBILITY_WINDOW_DAYS} days from enrollment) has expired`,
      );
    }

    const amountPaid = Number(enrollment.amountPaid);
    const requestedAmount = dto.requestedAmount ?? amountPaid;
    if (requestedAmount <= 0) {
      throw new BadRequestException('Requested refund amount must be greater than zero');
    }
    if (requestedAmount > amountPaid) {
      throw new BadRequestException('Requested amount cannot exceed the amount paid');
    }

    const refund = await this.prisma.refund.create({
      data: {
        enrollmentId: dto.enrollmentId,
        studentId,
        reason: dto.reason,
        requestedAmount,
        isPartial: requestedAmount < amountPaid,
      },
    });

    this.logger.log(`Refund requested: ${refund.id} for enrollment ${dto.enrollmentId}`);
    return refund;
  }

  // ----------------------------------------------------------
  // READ — status lookup
  // ----------------------------------------------------------

  async findByStudent(studentId: string, page = 1, limit = 20) {
    const [data, total] = await this.prisma.$transaction([
      this.prisma.refund.findMany({
        where: { studentId },
        include: { enrollment: { include: { course: { select: { title: true } } } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.refund.count({ where: { studentId } }),
    ]);
    return { data, meta: { total, page, limit } };
  }

  async findAll(filters: { status?: RefundStatus; page?: number; limit?: number }) {
    const { status, page = 1, limit = 20 } = filters;
    const where = status ? { status } : {};

    const [data, total] = await this.prisma.$transaction([
      this.prisma.refund.findMany({
        where,
        include: {
          enrollment: { include: { course: { select: { title: true } } } },
          student: { select: { name: true, email: true, stellarAddress: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.refund.count({ where }),
    ]);
    return { data, meta: { total, page, limit } };
  }

  async findOne(id: string, requesterId: string, requesterRole: UserRole) {
    const refund = await this.prisma.refund.findUnique({
      where: { id },
      include: { enrollment: { include: { course: { select: { title: true } } } } },
    });
    if (!refund) throw new NotFoundException('Refund not found');
    if (requesterRole !== UserRole.ADMIN && refund.studentId !== requesterId) {
      throw new ForbiddenException('This refund request does not belong to you');
    }
    return refund;
  }

  // ----------------------------------------------------------
  // ADMIN — approve / reject / process
  // ----------------------------------------------------------

  async approve(id: string, adminId: string, dto: ApproveRefundDto) {
    const refund = await this.getPendingOrThrow(id);

    const allowedTransitions = this.getAllowedRefundTransitions(refund.status);
    if (!allowedTransitions.includes(RefundStatus.APPROVED)) {
      throw new BadRequestException(
        `Cannot transition refund from ${refund.status} to APPROVED. Allowed transitions: ${allowedTransitions.join(', ')}`,
      );
    }

    const enrollment = await this.prisma.enrollment.findUniqueOrThrow({
      where: { id: refund.enrollmentId },
    });

    const requestedAmount = Number(refund.requestedAmount);
    const approvedAmount = dto.approvedAmount ?? requestedAmount;
    if (approvedAmount > requestedAmount) {
      throw new BadRequestException('Approved amount cannot exceed the requested amount');
    }
    if (approvedAmount > Number(enrollment.amountPaid)) {
      throw new BadRequestException('Approved amount cannot exceed the amount paid');
    }

    return this.prisma.refund.update({
      where: { id },
      data: {
        status: RefundStatus.APPROVED,
        approvedAmount,
        isPartial: approvedAmount < Number(enrollment.amountPaid),
        adminNote: dto.adminNote,
      },
    });
  }

  async reject(id: string, adminId: string, dto: RejectRefundDto) {
    const refund = await this.getPendingOrThrow(id);

    const allowedTransitions = this.getAllowedRefundTransitions(refund.status);
    if (!allowedTransitions.includes(RefundStatus.REJECTED)) {
      throw new BadRequestException(
        `Cannot transition refund from ${refund.status} to REJECTED. Allowed transitions: ${allowedTransitions.join(', ')}`,
      );
    }

    return this.prisma.refund.update({
      where: { id },
      data: { status: RefundStatus.REJECTED, adminNote: dto.reason },
    });
  }

  async process(id: string, adminId: string, dto: ProcessRefundDto) {
    const refund = await this.prisma.refund.findUnique({ where: { id } });
    if (!refund) throw new NotFoundException('Refund not found');

    const allowedTransitions = this.getAllowedRefundTransitions(refund.status);
    if (!allowedTransitions.includes(RefundStatus.PROCESSED)) {
      throw new BadRequestException(
        `Cannot transition refund from ${refund.status} to PROCESSED. Allowed transitions: ${allowedTransitions.join(', ')}`,
      );
    }

    // Never mark a refund processed without confirming the transaction: an
    // unreachable RPC used to come back as null and skip this check (#247).
    let txStatus: { status: string; successful: boolean };
    try {
      txStatus = await this.stellar.getTransactionStatus(dto.txHash);
    } catch (error) {
      if (error instanceof StellarIntegrationError) throw error.toHttpException();
      throw error;
    }
    if (!txStatus.successful) {
      throw new BadRequestException(
        txStatus.status === 'NOT_FOUND'
          ? 'The provided refund transaction was not found on-chain'
          : 'The provided refund transaction did not succeed on-chain',
      );
    }

    const enrollment = await this.prisma.enrollment.findUniqueOrThrow({
      where: { id: refund.enrollmentId },
    });
    const isFullRefund = Number(refund.approvedAmount) >= Number(enrollment.amountPaid);

    const [updatedRefund] = await this.prisma.$transaction([
      this.prisma.refund.update({
        where: { id },
        data: { status: RefundStatus.PROCESSED, txHash: dto.txHash, processedAt: new Date() },
      }),
      ...(isFullRefund
        ? [this.prisma.enrollment.update({
            where: { id: refund.enrollmentId },
            data: { status: EnrollmentStatus.REFUNDED },
          })]
        : []),
    ]);

    this.logger.log(`Refund processed: ${id} by admin ${adminId}`);
    return updatedRefund;
  }

  // ----------------------------------------------------------
  // HELPERS
  // ----------------------------------------------------------

  private async getPendingOrThrow(id: string) {
    const refund = await this.prisma.refund.findUnique({ where: { id } });
    if (!refund) throw new NotFoundException('Refund not found');
    if (refund.status !== RefundStatus.PENDING) {
      throw new BadRequestException(`Refund is not pending (current status: ${refund.status})`);
    }
    return refund;
  }

  private getAllowedRefundTransitions(current: RefundStatus): RefundStatus[] {
    switch (current) {
      case RefundStatus.PENDING:
        return [RefundStatus.APPROVED, RefundStatus.REJECTED];
      case RefundStatus.APPROVED:
        return [RefundStatus.PROCESSED, RefundStatus.REJECTED];
      default:
        return [];
    }
  }
}
