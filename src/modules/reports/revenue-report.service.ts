// revenue-report.service.ts — issues #62 and #211: platform, per-instructor and per-course revenue reports
import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { parseRangeEnd } from '../../common/utils/date.util';
import { RefundStatus } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { RevenueGroupBy, RevenueReportQueryDto } from './dto/revenue-report-query.dto';

/** Money fields shared by every bucket, in USDC rounded to 2 decimals. */
export interface MoneyTotals {
  enrollmentCount: number;
  grossRevenue: number;
  platformFee: number;
  instructorNet: number;
  refundCount: number;
  refundedAmount: number;
  /** Gross revenue minus refunds processed in the period. */
  netRevenue: number;
  /** Instructor share after their part of the refunds. */
  instructorNetAfterRefunds: number;
}

export interface CourseBucket extends MoneyTotals {
  courseId: string;
  courseTitle: string;
  instructorAddress: string;
  instructorId: string | null;
  instructorName: string | null;
}

export interface InstructorBucket extends MoneyTotals {
  instructorAddress: string;
  instructorId: string | null;
  instructorName: string | null;
  courseCount: number;
}

export interface SeriesBucket extends MoneyTotals {
  /** Start of the bucket: YYYY-MM-DD for day and week (ISO week, Monday), YYYY-MM for month. */
  period: string;
}

/** Internal accumulator, in integer cents so sums never drift. */
interface CentTotals {
  enrollmentCount: number;
  gross: number;
  fee: number;
  net: number;
  refundCount: number;
  refunded: number;
  refundedInstructorShare: number;
}

interface CourseInfo {
  id: string;
  title: string;
  instructorAddress: string;
  platformFeePercent: number;
  instructor: { id: string; name: string | null } | null;
}

const CURRENCY = 'USDC';

const emptyCents = (): CentTotals => ({
  enrollmentCount: 0,
  gross: 0,
  fee: 0,
  net: 0,
  refundCount: 0,
  refunded: 0,
  refundedInstructorShare: 0,
});

/** USDC (Decimal, string or number) to integer cents. */
export function toCents(value: unknown): number {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

/** Platform fee for an amount in cents, rounded half up to the cent. */
export function feeCents(amountCents: number, feePercent: number): number {
  return Math.round((amountCents * (feePercent ?? 0)) / 100);
}

/** Bucket key for a date, in UTC. */
export function periodKey(date: Date, groupBy: RevenueGroupBy): string {
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  if (groupBy === 'month') return date.toISOString().slice(0, 7);
  if (groupBy === 'week') {
    const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
    const day = d.getUTCDay() || 7; // Monday = 1 … Sunday = 7
    d.setUTCDate(d.getUTCDate() - (day - 1));
    return iso(d);
  }
  return iso(date);
}

@Injectable()
export class RevenueReportService {
  constructor(private readonly prisma: PrismaService) {}

  /** Admin report: the whole platform, or one instructor or course. */
  async generate(query: RevenueReportQueryDto) {
    const { startDate, endDate, instructorId, courseId } = query;
    this.validatePeriod(startDate, endDate);

    let instructorAddress: string | undefined;
    if (instructorId) {
      const instructor = await this.prisma.user.findUnique({ where: { id: instructorId } });
      if (!instructor || !instructor.stellarAddress) {
        throw new NotFoundException('Instructor not found');
      }
      instructorAddress = instructor.stellarAddress;
    }
    if (courseId) {
      const course = await this.prisma.course.findUnique({ where: { id: courseId } });
      if (!course) throw new NotFoundException('Course not found');
    }

    return this.build(query, instructorAddress);
  }

  /**
   * An instructor's own report. Always scoped to the caller's courses; an
   * `instructorId` in the query is ignored, and a `courseId` must be theirs.
   */
  async generateForInstructor(instructorAddress: string | null | undefined, query: RevenueReportQueryDto) {
    if (!instructorAddress) {
      throw new BadRequestException('Your account has no Stellar address, so it owns no courses');
    }
    this.validatePeriod(query.startDate, query.endDate);
    if (query.courseId) {
      const course = await this.prisma.course.findUnique({ where: { id: query.courseId } });
      if (!course || course.instructorAddress !== instructorAddress) {
        throw new NotFoundException('Course not found');
      }
    }
    return this.build({ ...query, instructorId: undefined }, instructorAddress);
  }

  private async build(query: RevenueReportQueryDto, instructorAddress?: string) {
    const where: any = {
      status: { not: EnrollmentStatus.REFUNDED },
    };
    if (startDate && endDate) {
      where.enrolledAt = { gte: new Date(startDate), lte: parseRangeEnd(endDate) };
    }
    this.validatePeriod(query.startDate, query.endDate);
    if (query.courseId) {
      const course = await this.prisma.course.findUnique({ where: { id: query.courseId } });
      if (!course || course.instructorAddress !== instructorAddress) {
        throw new NotFoundException('Course not found');
      }
    }
    return this.build({ ...query, instructorId: undefined }, instructorAddress);
  }

  private async build(query: RevenueReportQueryDto, instructorAddress?: string) {
    const { startDate, endDate, courseId, format, groupBy } = query;
    const range = startDate && endDate ? { gte: new Date(startDate), lte: new Date(endDate) } : undefined;

    const courseScope: Record<string, unknown> = {};
    if (instructorAddress) courseScope.instructorAddress = instructorAddress;

    const courseSelect = {
      id: true,
      title: true,
      instructorAddress: true,
      platformFeePercent: true,
      instructor: { select: { id: true, name: true } },
    } as const;

    // Every paid enrollment counts as revenue when it happened; refunds are
    // booked separately, when they were processed. Excluding refunded
    // enrollments instead (the old behaviour) dropped partial refunds' kept
    // part and hid refunds of earlier sales.
    const enrollmentWhere: Record<string, unknown> = {};
    if (range) enrollmentWhere.enrolledAt = range;
    if (courseId) enrollmentWhere.courseId = courseId;
    if (instructorAddress) enrollmentWhere.course = courseScope;

    const refundWhere: Record<string, unknown> = { status: RefundStatus.PROCESSED };
    if (range) refundWhere.processedAt = range;
    const refundEnrollment: Record<string, unknown> = {};
    if (courseId) refundEnrollment.courseId = courseId;
    if (instructorAddress) refundEnrollment.course = courseScope;
    if (Object.keys(refundEnrollment).length) refundWhere.enrollment = refundEnrollment;

    const [enrollments, refunds] = await Promise.all([
      this.prisma.enrollment.findMany({
        where: enrollmentWhere,
        select: { amountPaid: true, enrolledAt: true, course: { select: courseSelect } },
      }),
      this.prisma.refund.findMany({
        where: refundWhere,
        select: {
          requestedAmount: true,
          approvedAmount: true,
          processedAt: true,
          createdAt: true,
          enrollment: { select: { course: { select: courseSelect } } },
        },
      }),
    ]);

    const courses = new Map<string, CourseInfo>();
    const byCourse = new Map<string, CentTotals>();
    const series = new Map<string, CentTotals>();
    const bucket = (map: Map<string, CentTotals>, key: string) => {
      let b = map.get(key);
      if (!b) map.set(key, (b = emptyCents()));
      return b;
    };

    for (const enrollment of enrollments) {
      const course = enrollment.course as CourseInfo;
      courses.set(course.id, course);
      const gross = toCents(enrollment.amountPaid);
      const fee = feeCents(gross, course.platformFeePercent);
      const targets = [bucket(byCourse, course.id)];
      if (groupBy) targets.push(bucket(series, periodKey(enrollment.enrolledAt, groupBy)));
      for (const t of targets) {
        t.enrollmentCount += 1;
        t.gross += gross;
        t.fee += fee;
        t.net += gross - fee;
      }
    }

    for (const refund of refunds) {
      const course = refund.enrollment.course as CourseInfo;
      courses.set(course.id, course);
      const amount = toCents(refund.approvedAmount ?? refund.requestedAmount);
      const instructorShare = amount - feeCents(amount, course.platformFeePercent);
      const targets = [bucket(byCourse, course.id)];
      if (groupBy) {
        targets.push(bucket(series, periodKey(refund.processedAt ?? refund.createdAt, groupBy)));
      }
      for (const t of targets) {
        t.refundCount += 1;
        t.refunded += amount;
        t.refundedInstructorShare += instructorShare;
      }
    }

    const courseRows: CourseBucket[] = [...byCourse.entries()].map(([id, cents]) => {
      const course = courses.get(id)!;
      return {
        courseId: course.id,
        courseTitle: course.title,
        instructorAddress: course.instructorAddress,
        instructorId: course.instructor?.id ?? null,
        instructorName: course.instructor?.name ?? null,
        ...this.toMoney(cents),
      };
    });

    const instructorCents = new Map<string, { cents: CentTotals; courses: Set<string>; course: CourseInfo }>();
    for (const [id, cents] of byCourse) {
      const course = courses.get(id)!;
      const entry = instructorCents.get(course.instructorAddress) ?? {
        cents: emptyCents(),
        courses: new Set<string>(),
        course,
      };
      this.addCents(entry.cents, cents);
      entry.courses.add(id);
      instructorCents.set(course.instructorAddress, entry);
    }
    const instructorRows: InstructorBucket[] = [...instructorCents.entries()].map(([address, e]) => ({
      instructorAddress: address,
      instructorId: e.course.instructor?.id ?? null,
      instructorName: e.course.instructor?.name ?? null,
      courseCount: e.courses.size,
      ...this.toMoney(e.cents),
    }));

    const totals = emptyCents();
    for (const cents of byCourse.values()) this.addCents(totals, cents);

    const seriesRows: SeriesBucket[] | undefined = groupBy
      ? [...series.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([period, cents]) => ({ period, ...this.toMoney(cents) }))
      : undefined;

    const report = {
      period: { startDate: startDate ?? null, endDate: endDate ?? null },
      generatedAt: new Date(),
      currency: CURRENCY,
      platformTotals: this.toMoney(totals),
      byInstructor: instructorRows,
      byCourse: courseRows,
      rows: courseRows,
      ...(seriesRows ? { groupBy, series: seriesRows } : {}),
    };
    return format === 'csv' ? { ...report, csv: this.toCsv(courseRows) } : report;
  }

  private validatePeriod(startDate?: string, endDate?: string): void {
    if (!startDate && !endDate) return;
    if (!startDate || !endDate) {
      throw new BadRequestException('Both startDate and endDate must be provided together');
    }
    const start = new Date(startDate);
    const end = new Date(endDate);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      throw new BadRequestException('startDate and endDate must be valid ISO date strings');
    }
    if (start > end) {
      throw new BadRequestException('startDate must be before or equal to endDate');
    }
    if (end.getTime() > Date.now()) {
      throw new BadRequestException('endDate cannot be in the future');
    }
  }

  private addCents(into: CentTotals, from: CentTotals): void {
    into.enrollmentCount += from.enrollmentCount;
    into.gross += from.gross;
    into.fee += from.fee;
    into.net += from.net;
    into.refundCount += from.refundCount;
    into.refunded += from.refunded;
    into.refundedInstructorShare += from.refundedInstructorShare;
  }

  /** Cents to the public USDC shape (2 decimals). */
  private toMoney(c: CentTotals): MoneyTotals {
    const usdc = (cents: number) => cents / 100;
    return {
      enrollmentCount: c.enrollmentCount,
      grossRevenue: usdc(c.gross),
      platformFee: usdc(c.fee),
      instructorNet: usdc(c.net),
      refundCount: c.refundCount,
      refundedAmount: usdc(c.refunded),
      netRevenue: usdc(c.gross - c.refunded),
      instructorNetAfterRefunds: usdc(c.net - c.refundedInstructorShare),
    };
  }

  toCsv(rows: CourseBucket[]): string {
    const headers = [
      'courseId', 'courseTitle', 'instructorName', 'instructorAddress',
      'enrollmentCount', 'grossRevenue', 'platformFee', 'instructorNet',
      'refundCount', 'refundedAmount', 'netRevenue', 'instructorNetAfterRefunds',
    ];
    const escape = (value: unknown) => {
      let str = String(value ?? '');
      // Neutralise spreadsheet formulas in free-text cells (course titles, names).
      if (/^[=+\-@\t\r]/.test(str) && typeof value === 'string') str = `'${str}`;
      return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
    };
    const lines = rows.map((r) =>
      [
        r.courseId, r.courseTitle, r.instructorName, r.instructorAddress,
        r.enrollmentCount, r.grossRevenue, r.platformFee, r.instructorNet,
        r.refundCount, r.refundedAmount, r.netRevenue, r.instructorNetAfterRefunds,
      ].map(escape).join(','),
    );
    return [headers.join(','), ...lines].join('\n');
  }
}
