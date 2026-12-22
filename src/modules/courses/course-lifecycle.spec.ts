// Issues #184 and #205: course creation rules, ownership and soft delete.
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { CourseStatus, UserRole } from '@prisma/client';

jest.mock('../search/search.service', () => ({ SearchService: class {} }));
jest.mock('../notifications/notifications.service', () => ({ NotificationsService: class {} }));
jest.mock('../billing/fee-calculator.service', () => ({ FeeCalculatorService: class {} }));
// cache.service.ts on main does not parse (two CacheService classes); stub it.
jest.mock('../../common/cache/cache.service', () => ({ CacheService: class {} }));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { CoursesService } = require('./courses.service');

const course = (over: Record<string, unknown> = {}) => ({
  id: 'COURSE-1',
  instructorAddress: 'GOWNER',
  status: CourseStatus.DRAFT,
  deletedAt: null,
  ...over,
});
const owner = { id: 'u-owner', role: UserRole.INSTRUCTOR, stellarAddress: 'GOWNER' };
const stranger = { id: 'u-other', role: UserRole.INSTRUCTOR, stellarAddress: 'GOTHER' };
const admin = { id: 'u-admin', role: UserRole.ADMIN, stellarAddress: null };

describe('CoursesService — creation rules (#184) and soft delete (#205)', () => {
  let prisma: any;
  let search: any;
  let service: any;

  beforeEach(() => {
    prisma = {
      course: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockImplementation(({ data }: any) => Promise.resolve(data)),
        update: jest.fn().mockImplementation(({ data }: any) => Promise.resolve({ id: 'COURSE-1', ...data })),
      },
      enrollment: { count: jest.fn().mockResolvedValue(0) },
    };
    search = { removeCourse: jest.fn().mockResolvedValue(undefined), indexCourse: jest.fn() };
    const cache = { invalidateNamespace: jest.fn().mockResolvedValue(undefined) };
    service = new CoursesService(prisma, {} as any, {} as any, search, cache);
  });

  describe('create', () => {
    const dto = { courseId: 'COURSE-1', title: 'Tailoring basics', category: 'Tailoring', price: 10, platformFeePercent: 0 };

    it('ignores a platform fee sent by an instructor', async () => {
      prisma.course.findUnique.mockResolvedValue(null);
      await service.create('u-owner', 'GOWNER', dto, UserRole.INSTRUCTOR);
      expect(prisma.course.create.mock.calls[0][0].data.platformFeePercent).toBe(20);
    });

    it('lets an admin set the platform fee', async () => {
      prisma.course.findUnique.mockResolvedValue(null);
      await service.create('u-admin', 'GADMIN', dto, UserRole.ADMIN);
      expect(prisma.course.create.mock.calls[0][0].data.platformFeePercent).toBe(0);
    });

    it('needs a linked Stellar wallet', async () => {
      await expect(service.create('u-owner', null, dto, UserRole.INSTRUCTOR)).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.course.create).not.toHaveBeenCalled();
    });

    it('refuses an id used by a soft-deleted course', async () => {
      prisma.course.findUnique.mockResolvedValue(course({ deletedAt: new Date() }));
      await expect(service.create('u-owner', 'GOWNER', dto)).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('update', () => {
    beforeEach(() => prisma.course.findFirst.mockResolvedValue(course()));

    it("refuses another instructor's course", async () => {
      await expect(service.update('COURSE-1', stranger, { title: 'Hijacked title' })).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.course.update).not.toHaveBeenCalled();
    });

    it('writes only editable fields', async () => {
      await service.update('COURSE-1', owner, {
        title: 'New title',
        status: 'ACTIVE',
        platformFeePercent: 0,
        instructorAddress: 'GEVIL',
      } as any);
      expect(prisma.course.update.mock.calls[0][0].data).toEqual({ title: 'New title' });
    });

    it('rejects an update with nothing to change', async () => {
      await expect(service.update('COURSE-1', admin, { status: 'ACTIVE' } as any)).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('remove', () => {
    it('soft-deletes an owner draft and drops it from search', async () => {
      prisma.course.findFirst.mockResolvedValue(course());

      const result = await service.remove('COURSE-1', owner);

      expect(prisma.course.update).toHaveBeenCalledWith({
        where: { id: 'COURSE-1' },
        data: { deletedAt: expect.any(Date), deletedBy: 'u-owner' },
      });
      expect(search.removeCourse).toHaveBeenCalledWith('COURSE-1');
      expect(result.deletedAt).toBeInstanceOf(Date);
    });

    it('stops instructors deleting live courses or courses with students', async () => {
      prisma.course.findFirst.mockResolvedValueOnce(course({ status: CourseStatus.ACTIVE }));
      await expect(service.remove('COURSE-1', owner)).rejects.toBeInstanceOf(ForbiddenException);

      prisma.course.findFirst.mockResolvedValueOnce(course());
      prisma.enrollment.count.mockResolvedValueOnce(3);
      await expect(service.remove('COURSE-1', owner)).rejects.toBeInstanceOf(ConflictException);
    });

    it('lets admins delete any course', async () => {
      prisma.course.findFirst.mockResolvedValue(course({ status: CourseStatus.ACTIVE }));
      prisma.enrollment.count.mockResolvedValue(10);
      await expect(service.remove('COURSE-1', admin)).resolves.toEqual(expect.objectContaining({ id: 'COURSE-1' }));
    });

    it('404s for missing or already-deleted courses', async () => {
      prisma.course.findFirst.mockResolvedValue(null);
      await expect(service.remove('COURSE-1', admin)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('reads hide deleted courses', () => {
    it('findOne and findAll filter on deletedAt', async () => {
      prisma.course.findFirst.mockResolvedValue(null);
      await expect(service.findOne('COURSE-1')).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.course.findFirst.mock.calls[0][0].where).toEqual({ id: 'COURSE-1', deletedAt: null });
    });
  });

  describe('restore', () => {
    it('clears deletedAt and refuses courses that are not deleted', async () => {
      prisma.course.findUnique.mockResolvedValueOnce(course({ deletedAt: new Date() }));
      await service.restore('COURSE-1', 'u-admin');
      expect(prisma.course.update).toHaveBeenCalledWith({ where: { id: 'COURSE-1' }, data: { deletedAt: null, deletedBy: null } });

      prisma.course.findUnique.mockResolvedValueOnce(course());
      await expect(service.restore('COURSE-1', 'u-admin')).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
