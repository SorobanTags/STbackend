import { BadRequestException } from '@nestjs/common';
import { AdminExportService, EXPORT_MAX_ROWS, csvCell } from './admin-export.service';

describe('AdminExportService (#204)', () => {
  let prisma: any;
  let service: AdminExportService;
  let out: string;
  const write = (c: string) => (out += c);

  beforeEach(() => {
    out = '';
    prisma = {
      user: { findMany: jest.fn(), count: jest.fn() },
      enrollment: { findMany: jest.fn(), count: jest.fn() },
      certificate: { findMany: jest.fn(), count: jest.fn() },
    };
    service = new AdminExportService(prisma);
  });

  it('escapes CSV cells and neutralises formulas', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell(null)).toBe('');
  });

  it('validates entity, dates and status', () => {
    expect(() => service.buildWhere('secrets', {})).toThrow(BadRequestException);
    expect(() => service.buildWhere('users', { from: 'nope' })).toThrow(BadRequestException);
    expect(() => service.buildWhere('users', { from: '2026-02-01', to: '2026-01-01' })).toThrow(BadRequestException);
    expect(() => service.buildWhere('users', { status: 'GOD' })).toThrow(BadRequestException);
    expect(() => service.buildWhere('certificates', { status: 'X' })).toThrow(BadRequestException);

    expect(service.buildWhere('enrollments', { from: '2026-01-01', status: 'completed' }).where).toEqual({
      enrolledAt: { gte: new Date('2026-01-01') },
      status: 'COMPLETED',
    });
  });

  it('exports only allowlisted user columns', async () => {
    prisma.user.findMany.mockResolvedValueOnce([
      { id: 'u1', email: 'a@x.test', name: 'A', role: 'ADMIN', twoFactorSecret: 'SECRET', createdAt: new Date('2026-01-01T00:00:00Z') },
    ]);

    await service.stream('users', {}, write, 'admin-1');

    const [header, row] = out.trim().split('\n');
    expect(header.split(',')).not.toContain('twoFactorSecret');
    expect(out).not.toContain('SECRET');
    expect(row).toContain('a@x.test');
    expect(row).toContain('2026-01-01T00:00:00.000Z');
  });

  it('pages with an id cursor until a short batch', async () => {
    const batch = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: `c${String(from + i).padStart(5, '0')}`, courseTitle: 't' }));
    prisma.certificate.findMany.mockResolvedValueOnce(batch(0, 1000)).mockResolvedValueOnce(batch(1000, 3));

    const { rows } = await service.stream('certificates', {}, write, 'admin-1');

    expect(rows).toBe(1003);
    expect(prisma.certificate.findMany).toHaveBeenCalledTimes(2);
    expect(prisma.certificate.findMany.mock.calls[1][0]).toEqual(
      expect.objectContaining({ cursor: { id: 'c00999' }, skip: 1, orderBy: { id: 'asc' } }),
    );
  });

  it('writes valid JSON with joined fields', async () => {
    prisma.enrollment.findMany.mockResolvedValueOnce([
      { id: 'e1', courseId: 'c1', course: { title: 'Baking' }, amountPaid: '12.50', status: 'ACTIVE' },
      { id: 'e2', courseId: 'c1', course: { title: 'Baking' }, amountPaid: '0', status: 'REFUNDED' },
    ]);

    await service.stream('enrollments', { format: 'json' }, write, 'admin-1');

    const parsed = JSON.parse(out);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual(expect.objectContaining({ courseTitle: 'Baking', amountPaid: 12.5 }));
  });

  it('reports truncation from the count', async () => {
    prisma.user.count.mockResolvedValue(EXPORT_MAX_ROWS + 1);
    await expect(service.count('users', {})).resolves.toEqual({ matched: EXPORT_MAX_ROWS + 1, truncated: true });
  });
});
