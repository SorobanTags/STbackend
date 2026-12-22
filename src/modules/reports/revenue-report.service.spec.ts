import { BadRequestException, NotFoundException } from '@nestjs/common';
import { RevenueReportService, feeCents, periodKey, toCents } from './revenue-report.service';

const course = (id: string, fee = 10, instructor = 'GINSTR1') => ({
  id,
  title: `Course ${id}`,
  instructorAddress: instructor,
  platformFeePercent: fee,
  instructor: { id: `user-${instructor}`, name: `Name ${instructor}` },
});

describe('RevenueReportService (#211)', () => {
  let prisma: any;
  let service: RevenueReportService;

  beforeEach(() => {
    prisma = {
      user: { findUnique: jest.fn() },
      course: { findUnique: jest.fn() },
      enrollment: { findMany: jest.fn().mockResolvedValue([]) },
      refund: { findMany: jest.fn().mockResolvedValue([]) },
    };
    service = new RevenueReportService(prisma);
  });

  describe('money helpers', () => {
    it('converts USDC to integer cents', () => {
      expect(toCents('19.99')).toBe(1999);
      expect(toCents(0.1 + 0.2)).toBe(30);
      expect(toCents(null)).toBe(0);
    });

    it('rounds the platform fee to the cent', () => {
      expect(feeCents(999, 15)).toBe(150); // 149.85 → 150
      expect(feeCents(1000, 0)).toBe(0);
    });

    it('buckets dates by day, ISO week and month in UTC', () => {
      const d = new Date('2026-12-17T23:30:00Z'); // a Thursday
      expect(periodKey(d, 'day')).toBe('2026-12-17');
      expect(periodKey(d, 'week')).toBe('2026-12-14');
      expect(periodKey(d, 'month')).toBe('2026-12');
      expect(periodKey(new Date('2026-12-20T10:00:00Z'), 'week')).toBe('2026-12-14'); // Sunday
    });
  });

  it('totals enrollments without floating-point drift', async () => {
    prisma.enrollment.findMany.mockResolvedValue(
      Array.from({ length: 3 }, () => ({ amountPaid: '0.10', enrolledAt: new Date(), course: course('c1', 10) })),
    );

    const report: any = await service.generate({});

    expect(report.platformTotals).toEqual(
      expect.objectContaining({ enrollmentCount: 3, grossRevenue: 0.3, platformFee: 0.03, instructorNet: 0.27 }),
    );
  });

  it('counts refunds processed in the period, including partial ones, without dropping the sale', async () => {
    prisma.enrollment.findMany.mockResolvedValue([
      { amountPaid: '100', enrolledAt: new Date('2026-11-02T00:00:00Z'), course: course('c1', 20) },
    ]);
    prisma.refund.findMany.mockResolvedValue([
      {
        requestedAmount: '100',
        approvedAmount: '40',
        processedAt: new Date('2026-11-20T00:00:00Z'),
        createdAt: new Date('2026-11-18T00:00:00Z'),
        enrollment: { course: course('c1', 20) },
      },
    ]);

    const report: any = await service.generate({});

    expect(report.byCourse[0]).toEqual(
      expect.objectContaining({
        grossRevenue: 100,
        platformFee: 20,
        instructorNet: 80,
        refundCount: 1,
        refundedAmount: 40,
        netRevenue: 60,
        instructorNetAfterRefunds: 48,
      }),
    );
    expect(prisma.refund.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ status: 'PROCESSED' }) }),
    );
  });

  it('filters refunds by processedAt and enrollments by enrolledAt for a period', async () => {
    await service.generate({ startDate: '2026-11-01', endDate: '2026-11-30' });

    const range = { gte: new Date('2026-11-01'), lte: new Date('2026-11-30') };
    expect(prisma.enrollment.findMany.mock.calls[0][0].where).toEqual({ enrolledAt: range });
    expect(prisma.refund.findMany.mock.calls[0][0].where).toEqual({ status: 'PROCESSED', processedAt: range });
  });

  it('groups totals into a sorted monthly series', async () => {
    prisma.enrollment.findMany.mockResolvedValue([
      { amountPaid: '10', enrolledAt: new Date('2026-10-05T00:00:00Z'), course: course('c1') },
      { amountPaid: '20', enrolledAt: new Date('2026-09-05T00:00:00Z'), course: course('c1') },
      { amountPaid: '5', enrolledAt: new Date('2026-10-25T00:00:00Z'), course: course('c2') },
    ]);

    const report: any = await service.generate({ groupBy: 'month' });

    expect(report.series.map((s: any) => [s.period, s.grossRevenue])).toEqual([
      ['2026-09', 20],
      ['2026-10', 15],
    ]);
  });

  it('rolls courses up per instructor', async () => {
    prisma.enrollment.findMany.mockResolvedValue([
      { amountPaid: '10', enrolledAt: new Date(), course: course('c1', 10, 'GA') },
      { amountPaid: '30', enrolledAt: new Date(), course: course('c2', 10, 'GA') },
      { amountPaid: '50', enrolledAt: new Date(), course: course('c3', 10, 'GB') },
    ]);

    const report: any = await service.generate({});
    const ga = report.byInstructor.find((r: any) => r.instructorAddress === 'GA');

    expect(ga).toEqual(expect.objectContaining({ courseCount: 2, enrollmentCount: 2, grossRevenue: 40 }));
  });

  it('includes a CSV with refund columns and neutralised formulas when format=csv', async () => {
    prisma.enrollment.findMany.mockResolvedValue([
      { amountPaid: '10', enrolledAt: new Date(), course: { ...course('c1'), title: '=HYPERLINK("x")' } },
    ]);

    const report: any = await service.generate({ format: 'csv' });
    const [header, row] = report.csv.split('\n');

    expect(header).toContain('refundedAmount,netRevenue,instructorNetAfterRefunds');
    expect(row).toContain(`"'=HYPERLINK(""x"")"`);
  });

  describe('instructor self-service', () => {
    it('scopes the report to the caller and ignores instructorId', async () => {
      await service.generateForInstructor('GME', { instructorId: 'someone-else' });

      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(prisma.enrollment.findMany.mock.calls[0][0].where).toEqual({ course: { instructorAddress: 'GME' } });
      expect(prisma.refund.findMany.mock.calls[0][0].where).toEqual({
        status: 'PROCESSED',
        enrollment: { course: { instructorAddress: 'GME' } },
      });
    });

    it("refuses a course the caller doesn't own", async () => {
      prisma.course.findUnique.mockResolvedValue({ id: 'c9', instructorAddress: 'GOTHER' });

      await expect(service.generateForInstructor('GME', { courseId: 'c9' })).rejects.toBeInstanceOf(NotFoundException);
    });

    it('needs a Stellar address', async () => {
      await expect(service.generateForInstructor(undefined, {})).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  it('still validates the period', async () => {
    await expect(service.generate({ startDate: '2026-11-01' })).rejects.toBeInstanceOf(BadRequestException);
  });
});
