// admin-export.service.ts — issue #204: admin CSV / JSON exports of platform data
//
// Each entity has an explicit column allowlist, so secrets (2FA secrets,
// tokens) and free-text fields nobody asked for never leave the database.
// Rows are read in id-ordered batches and written as they are read, so a large
// export does not load the whole table into memory.
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';

export const EXPORT_ENTITIES = ['users', 'courses', 'enrollments', 'payouts', 'certificates', 'refunds'] as const;
export type ExportEntity = (typeof EXPORT_ENTITIES)[number];
export type ExportFormat = 'csv' | 'json';

export interface ExportQuery {
  from?: string;
  to?: string;
  status?: string;
  format?: ExportFormat;
}

interface EntitySpec {
  delegate: string;
  /** Column → how to read it from a row. */
  columns: Record<string, (row: any) => unknown>;
  /** Field filtered by from/to. */
  dateField: string;
  /** Prisma enum field filtered by `status`, if any. */
  statusField?: string;
  statusValues?: string[];
  include?: Record<string, unknown>;
}

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : d ?? null);
const num = (d: unknown) => (d == null ? null : Number(d));

export const EXPORT_SPECS: Record<ExportEntity, EntitySpec> = {
  users: {
    delegate: 'user',
    dateField: 'createdAt',
    statusField: 'role',
    statusValues: ['STUDENT', 'INSTRUCTOR', 'ADMIN'],
    columns: {
      id: (r) => r.id,
      email: (r) => r.email,
      name: (r) => r.name,
      role: (r) => r.role,
      stellarAddress: (r) => r.stellarAddress,
      isVerified: (r) => r.isVerified,
      isBanned: (r) => r.isBanned,
      isSuspended: (r) => r.isSuspended,
      twoFactorEnabled: (r) => r.twoFactorEnabled,
      createdAt: (r) => iso(r.createdAt),
    },
  },
  courses: {
    delegate: 'course',
    dateField: 'createdAt',
    statusField: 'status',
    statusValues: ['DRAFT', 'PENDING', 'ACTIVE', 'PAUSED', 'ARCHIVED'],
    columns: {
      id: (r) => r.id,
      title: (r) => r.title,
      category: (r) => r.category,
      level: (r) => r.level,
      language: (r) => r.language,
      instructorAddress: (r) => r.instructorAddress,
      status: (r) => r.status,
      price: (r) => num(r.price),
      platformFeePercent: (r) => r.platformFeePercent,
      totalLessons: (r) => r.totalLessons,
      totalEnrollments: (r) => r.totalEnrollments,
      avgRating: (r) => r.avgRating,
      approvedAt: (r) => iso(r.approvedAt),
      createdAt: (r) => iso(r.createdAt),
    },
  },
  enrollments: {
    delegate: 'enrollment',
    dateField: 'enrolledAt',
    statusField: 'status',
    statusValues: ['ACTIVE', 'COMPLETED', 'REFUNDED'],
    include: { course: { select: { title: true } } },
    columns: {
      id: (r) => r.id,
      studentId: (r) => r.studentId,
      courseId: (r) => r.courseId,
      courseTitle: (r) => r.course?.title ?? null,
      status: (r) => r.status,
      amountPaid: (r) => num(r.amountPaid),
      progressPercent: (r) => r.progressPercent,
      txHash: (r) => r.txHash,
      enrolledAt: (r) => iso(r.enrolledAt),
      completedAt: (r) => iso(r.completedAt),
    },
  },
  payouts: {
    delegate: 'payout',
    dateField: 'createdAt',
    statusField: 'status',
    columns: {
      id: (r) => r.id,
      instructorId: (r) => r.instructorId,
      amount: (r) => num(r.amount),
      currency: (r) => r.currency,
      status: (r) => r.status,
      txHash: (r) => r.txHash,
      periodStart: (r) => iso(r.periodStart),
      periodEnd: (r) => iso(r.periodEnd),
      processedAt: (r) => iso(r.processedAt),
      createdAt: (r) => iso(r.createdAt),
    },
  },
  certificates: {
    delegate: 'certificate',
    dateField: 'issuedAt',
    columns: {
      id: (r) => r.id,
      studentId: (r) => r.studentId,
      courseId: (r) => r.courseId,
      courseTitle: (r) => r.courseTitle,
      instructorAddress: (r) => r.instructorAddress,
      isRevoked: (r) => r.isRevoked,
      revokedAt: (r) => iso(r.revokedAt),
      txHash: (r) => r.txHash,
      issuedAt: (r) => iso(r.issuedAt),
    },
  },
  refunds: {
    delegate: 'refund',
    dateField: 'createdAt',
    statusField: 'status',
    statusValues: ['PENDING', 'APPROVED', 'REJECTED', 'PROCESSED'],
    columns: {
      id: (r) => r.id,
      enrollmentId: (r) => r.enrollmentId,
      studentId: (r) => r.studentId,
      status: (r) => r.status,
      requestedAmount: (r) => num(r.requestedAmount),
      approvedAmount: (r) => num(r.approvedAmount),
      isPartial: (r) => r.isPartial,
      txHash: (r) => r.txHash,
      processedAt: (r) => iso(r.processedAt),
      createdAt: (r) => iso(r.createdAt),
    },
  },
};

export const EXPORT_BATCH_SIZE = 1000;
export const EXPORT_MAX_ROWS = 100_000;

/** CSV cell: quoted when needed, with spreadsheet formulas neutralised. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(str)) str = `'${str}`;
  return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

@Injectable()
export class AdminExportService {
  private readonly logger = new Logger(AdminExportService.name);

  constructor(private readonly prisma: PrismaService) {}

  listEntities() {
    return EXPORT_ENTITIES.map((entity) => ({
      entity,
      columns: Object.keys(EXPORT_SPECS[entity].columns),
      dateField: EXPORT_SPECS[entity].dateField,
      statusField: EXPORT_SPECS[entity].statusField ?? null,
    }));
  }

  /** Validates the request and builds the Prisma `where`. */
  buildWhere(entity: string, query: ExportQuery): { spec: EntitySpec; where: Record<string, unknown> } {
    if (!(EXPORT_ENTITIES as readonly string[]).includes(entity)) {
      throw new BadRequestException(`Unknown export "${entity}". Use one of: ${EXPORT_ENTITIES.join(', ')}`);
    }
    const spec = EXPORT_SPECS[entity as ExportEntity];
    const where: Record<string, unknown> = {};

    const range: Record<string, Date> = {};
    for (const [key, op] of [['from', 'gte'], ['to', 'lte']] as const) {
      const raw = query[key];
      if (!raw) continue;
      const date = new Date(raw);
      if (Number.isNaN(date.getTime())) throw new BadRequestException(`${key} must be an ISO date`);
      range[op] = date;
    }
    if (range.gte && range.lte && range.gte > range.lte) {
      throw new BadRequestException('from must be before to');
    }
    if (Object.keys(range).length) where[spec.dateField] = range;

    if (query.status) {
      if (!spec.statusField) throw new BadRequestException(`${entity} cannot be filtered by status`);
      const status = query.status.toUpperCase();
      if (spec.statusValues && !spec.statusValues.includes(status)) {
        throw new BadRequestException(`status must be one of: ${spec.statusValues.join(', ')}`);
      }
      where[spec.statusField] = status;
    }
    return { spec, where };
  }

  /** How many rows match, and whether the export will be cut at EXPORT_MAX_ROWS. */
  async count(entity: string, query: ExportQuery): Promise<{ matched: number; truncated: boolean }> {
    const { spec, where } = this.buildWhere(entity, query);
    const matched: number = await (this.prisma as any)[spec.delegate].count({ where });
    return { matched, truncated: matched > EXPORT_MAX_ROWS };
  }

  /**
   * Streams an export to `write`, batch by batch. Returns the row count.
   * Stops at EXPORT_MAX_ROWS; narrow the date range for more.
   */
  async stream(
    entity: string,
    query: ExportQuery,
    write: (chunk: string) => void,
    adminId: string,
  ): Promise<{ rows: number }> {
    const format: ExportFormat = query.format === 'json' ? 'json' : 'csv';
    const { spec, where } = this.buildWhere(entity, query);
    const delegate = (this.prisma as any)[spec.delegate];
    const columns = Object.entries(spec.columns);

    if (format === 'csv') write(columns.map(([name]) => name).join(',') + '\n');
    else write('[');

    let cursor: string | undefined;
    let rows = 0;
    for (;;) {
      const take = Math.min(EXPORT_BATCH_SIZE, EXPORT_MAX_ROWS - rows);
      if (take <= 0) break;
      const batch: any[] = await delegate.findMany({
        where,
        orderBy: { id: 'asc' },
        take,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        ...(spec.include ? { include: spec.include } : {}),
      });
      for (const row of batch) {
        const values = columns.map(([, read]) => read(row));
        if (format === 'csv') {
          write(values.map(csvCell).join(',') + '\n');
        } else {
          const obj = Object.fromEntries(columns.map(([name], i) => [name, values[i]]));
          write((rows ? ',' : '') + JSON.stringify(obj));
        }
        rows += 1;
      }
      if (batch.length < take) break;
      cursor = batch[batch.length - 1].id;
    }
    if (format === 'json') write(']');

    this.logger.log(
      `Admin ${adminId} exported ${rows} ${entity} row(s) as ${format} ` +
        `filters=${JSON.stringify({ from: query.from, to: query.to, status: query.status })}`,
    );
    return { rows };
  }
}
