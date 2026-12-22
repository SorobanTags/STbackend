import {
  Injectable, NotFoundException, ForbiddenException,
  BadRequestException, ConflictException, Logger, Optional,
} from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  DisputeStatus, DisputeReferenceType, NotificationType, AuditAction, AuditTargetType,
} from '@prisma/client';
import { FileDisputeDto } from './dto/file-dispute.dto';
import { ResolveDisputeDto } from './dto/resolve-dispute.dto';
import { MAX_PAGE_SIZE } from '../../common/dto/pagination-query.dto';

const DISPUTE_AUDIT_ACTIONS: Partial<Record<DisputeStatus, AuditAction>> = {
  [DisputeStatus.RESOLVED]: AuditAction.DISPUTE_RESOLVED,
  [DisputeStatus.REJECTED]: AuditAction.DISPUTE_REJECTED,
  [DisputeStatus.CLOSED]: AuditAction.DISPUTE_CLOSED,
};

@Injectable()
export class DisputesService {
  private readonly logger = new Logger(DisputesService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  // ----------------------------------------------------------
  // FILE A DISPUTE (student)
  // ----------------------------------------------------------

  async file(studentId: string, dto: FileDisputeDto) {
    // Validate the referenced record belongs to this student
    await this.validateReference(studentId, dto.referenceType, dto.referenceId);

    const dispute = await this.prisma.dispute.create({
      data: {
        filedById: studentId,
        referenceType: dto.referenceType,
        referenceId: dto.referenceId,
        subject: dto.subject,
        description: dto.description,
        status: DisputeStatus.OPEN,
      },
      include: {
        filedBy: { select: { id: true, name: true, stellarAddress: true } },
      },
    });

    this.logger.log(`Dispute filed: ${dispute.id} by student ${studentId}`);
    return dispute;
  }

  // ----------------------------------------------------------
  // READ
  // ----------------------------------------------------------

  /** Get all disputes — admin only */
  async findAll(
    page = 1,
    limit = 20,
    status?: DisputeStatus,
  ) {
    ({ page, limit } = this.normalisePagination(page, limit));
    const where: any = {};
    if (status) where.status = status;

    const [disputes, total] = await this.prisma.$transaction([
      this.prisma.dispute.findMany({
        where,
        include: {
          filedBy: { select: { id: true, name: true, stellarAddress: true } },
          resolvedBy: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.dispute.count({ where }),
    ]);

    return { data: disputes, meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
  }

  /** Get a single dispute by ID */
  async findOne(id: string) {
    const dispute = await this.prisma.dispute.findUnique({
      where: { id },
      include: {
        filedBy: { select: { id: true, name: true, stellarAddress: true } },
        resolvedBy: { select: { id: true, name: true } },
      },
    });
    if (!dispute) throw new NotFoundException(`Dispute ${id} not found`);
    return dispute;
  }

  /** Get disputes filed by the authenticated student */
  async findMyDisputes(studentId: string, page = 1, limit = 20) {
    ({ page, limit } = this.normalisePagination(page, limit));
    const [disputes, total] = await this.prisma.$transaction([
      this.prisma.dispute.findMany({
        where: { filedById: studentId },
        include: {
          resolvedBy: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.dispute.count({ where: { filedById: studentId } }),
    ]);

    return { data: disputes, meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
  }

  // ----------------------------------------------------------
  // STATUS TRANSITION — admin moves dispute through stages
  // ----------------------------------------------------------

  async markUnderReview(id: string) {
    const dispute = await this.findOne(id);

    if (dispute.status !== DisputeStatus.OPEN) {
      throw new BadRequestException('Only OPEN disputes can be moved to UNDER_REVIEW');
    }

    // Conditional on the observed status so a concurrent admin action loses instead of overwriting
    const { count } = await this.prisma.dispute.updateMany({
      where: { id, status: dispute.status },
      data: { status: DisputeStatus.UNDER_REVIEW },
    });
    if (count === 0) {
      throw new ConflictException('Dispute was modified concurrently; reload and retry');
    }

    return this.findOne(id);
  }

  // ----------------------------------------------------------
  // RESOLVE (admin)
  // ----------------------------------------------------------

  async resolve(id: string, adminId: string, dto: ResolveDisputeDto) {
    const dispute = await this.findOne(id);

    const allowedTransitions = this.getAllowedDisputeTransitions(dispute.status);
    if (!allowedTransitions.includes(dto.status)) {
      throw new BadRequestException(
        `Cannot transition dispute from ${dispute.status} to ${dto.status}. Allowed transitions: ${allowedTransitions.join(', ')}`,
      );
    }

    // Conditional on the observed status so a concurrent admin action loses instead of overwriting
    const auditAction = DISPUTE_AUDIT_ACTIONS[dto.status];
    const [updateResult] = await this.prisma.$transaction([
      this.prisma.dispute.updateMany({
        where: { id, status: dispute.status },
        data: {
          status: dto.status,
          adminNotes: dto.adminNotes,
          resolvedById: adminId,
          resolvedAt: new Date(),
        },
      }),
      ...(auditAction
        ? [this.prisma.adminAuditLog.create({
            data: {
              actorId: adminId,
              action: auditAction,
              targetType: AuditTargetType.DISPUTE,
              targetId: id,
              metadata: { from: dispute.status, to: dto.status, adminNotes: dto.adminNotes },
            },
          })]
        : []),
    ]);
    if (updateResult.count === 0) {
      throw new ConflictException('Dispute was modified concurrently; reload and retry');
    }

    const updated = await this.findOne(id);

    await this.notifications?.notifyUser(
      dispute.filedById,
      NotificationType.DISPUTE_RESOLVED,
      `Your dispute has been ${dto.status.toLowerCase()}`,
      `Your dispute "${dispute.subject}" has been reviewed. Admin notes: ${dto.adminNotes}`,
      { disputeId: id, status: dto.status },
    );

    this.logger.log(`Dispute ${id} resolved as ${dto.status} by admin ${adminId}`);
    return updated;
  }

  private getAllowedDisputeTransitions(currentStatus: DisputeStatus): DisputeStatus[] {
    const transitions: Record<DisputeStatus, DisputeStatus[]> = {
      [DisputeStatus.OPEN]: [DisputeStatus.UNDER_REVIEW, DisputeStatus.RESOLVED, DisputeStatus.REJECTED, DisputeStatus.CLOSED],
      [DisputeStatus.UNDER_REVIEW]: [DisputeStatus.RESOLVED, DisputeStatus.REJECTED, DisputeStatus.CLOSED],
      [DisputeStatus.RESOLVED]: [],
      [DisputeStatus.REJECTED]: [],
      [DisputeStatus.CLOSED]: [],
    };
    return transitions[currentStatus] || [];
  }

  // ----------------------------------------------------------
  // HELPERS
  // ----------------------------------------------------------

  /** Rejects bad page/limit before they reach Prisma (skip/take). */
  private normalisePagination(page: number, limit: number) {
    const p = Number(page);
    const l = Number(limit);
    if (!Number.isInteger(p) || p < 1) {
      throw new BadRequestException('page must be an integer >= 1');
    }
    if (!Number.isInteger(l) || l < 1 || l > MAX_PAGE_SIZE) {
      throw new BadRequestException(`limit must be an integer between 1 and ${MAX_PAGE_SIZE}`);
    }
    return { page: p, limit: l };
  }

  /**
   * Ensures the referenced record belongs to the student before allowing
   * them to file a dispute. Every DisputeReferenceType value must have an
   * ownership check here — this is the only guard on the student write path.
   */
  async validateReference(
    studentId: string,
    referenceType: DisputeReferenceType,
    referenceId: string,
  ): Promise<void> {
    if (referenceType === DisputeReferenceType.ENROLLMENT) {
      const enrollment = await this.prisma.enrollment.findUnique({
        where: { id: referenceId },
      });
      if (!enrollment) {
        throw new NotFoundException(`Enrollment ${referenceId} not found`);
      }
      if (enrollment.studentId !== studentId) {
        throw new ForbiddenException('You can only dispute your own enrollments');
      }
      return;
    }

    if (referenceType === DisputeReferenceType.PAYMENT) {
      const paymentDelegate = (this.prisma as any).payment;
      if (paymentDelegate?.findUnique) {
        const payment = await paymentDelegate.findUnique({
          where: { id: referenceId },
        });
        if (!payment) {
          throw new NotFoundException(`Payment ${referenceId} not found`);
        }
        if (payment.studentId !== studentId) {
          throw new ForbiddenException('You can only dispute your own payments');
        }
        return;
      }

      const enrollment = await this.prisma.enrollment.findFirst({
        where: { txHash: referenceId },
      });
      if (!enrollment) {
        throw new NotFoundException(
          `No enrollment found with payment txHash "${referenceId}"`,
        );
      }
      if (enrollment.studentId !== studentId) {
        throw new ForbiddenException('You can only dispute your own payments');
      }
      return;
    }

    if (referenceType === DisputeReferenceType.ASSIGNMENT) {
      const assignment = await this.prisma.assignment.findUnique({
        where: { id: referenceId },
      });
      if (!assignment) {
        throw new NotFoundException(`Assignment ${referenceId} not found`);
      }
      const directOwner = (assignment as any).studentId;
      if (directOwner !== undefined) {
        if (directOwner !== studentId) {
          throw new ForbiddenException('You can only dispute your own assignments');
        }
        return;
      }
      const submission = await (this.prisma as any).assignmentSubmission?.findUnique?.({
        where: { assignmentId_studentId: { assignmentId: referenceId, studentId } },
      });
      if (!submission) {
        throw new ForbiddenException('You can only dispute your own assignments');
      }
      return;
    }

    throw new BadRequestException('Invalid reference type');
  }
}
