import { ForbiddenException } from '@nestjs/common';

jest.mock('../notifications/notifications.service', () => ({ NotificationsService: class {} }));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { DripScheduleService } = require('./drip-schedule.service');

const modules = [
  { id: 'm1', title: 'Basics', position: 1, lessons: [{ id: 'l1' }, { id: 'l2' }] },
  { id: 'm2', title: 'Seams', position: 2, lessons: [{ id: 'l3' }] },
  { id: 'm3', title: 'Finishing', position: 3, lessons: [{ id: 'l4' }] },
];

describe('DripScheduleService — progressive enrollment (#209)', () => {
  let prisma: any;
  let service: any;

  beforeEach(() => {
    prisma = {
      courseDripConfig: { findUnique: jest.fn(), upsert: jest.fn().mockResolvedValue({}) },
      courseModule: { findMany: jest.fn().mockResolvedValue(modules) },
      lessonProgress: { findMany: jest.fn().mockResolvedValue([]) },
      enrollment: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
      lesson: { findUnique: jest.fn() },
      enrollmentLessonUnlock: { findUnique: jest.fn() },
      course: { findUnique: jest.fn() },
      user: { findFirst: jest.fn(), findUnique: jest.fn() },
    };
    service = new DripScheduleService(prisma, {} as any);
  });

  it('opens every module when gating is off', async () => {
    prisma.courseDripConfig.findUnique.mockResolvedValue({ requireModuleCompletion: false });
    const { modules: rows } = await service.getModuleProgression('e1', 'c1');
    expect(rows.every((m: any) => m.isUnlocked)).toBe(true);
  });

  it('opens a module only when all earlier modules are complete', async () => {
    prisma.courseDripConfig.findUnique.mockResolvedValue({ requireModuleCompletion: true });
    prisma.lessonProgress.findMany.mockResolvedValue([{ lessonId: 'l1' }, { lessonId: 'l2' }]);

    const { modules: rows } = await service.getModuleProgression('e1', 'c1');

    expect(rows.map((m: any) => [m.moduleId, m.completedLessons, m.isComplete, m.isUnlocked])).toEqual([
      ['m1', 2, true, true],
      ['m2', 0, false, true],
      ['m3', 0, false, false],
    ]);
  });

  it("reports the student's current module", async () => {
    prisma.enrollment.findUnique.mockResolvedValue({ id: 'e1' });
    prisma.courseDripConfig.findUnique.mockResolvedValue({ requireModuleCompletion: true });
    prisma.lessonProgress.findMany.mockResolvedValue([{ lessonId: 'l1' }]);

    const result = await service.getStudentProgression('s1', 'c1');

    expect(result).toEqual(expect.objectContaining({ requireModuleCompletion: true, currentModuleId: 'm1' }));
  });

  describe('validateLessonAccess', () => {
    const lesson = { id: 'l4', moduleId: 'm3', isFree: false, module: { courseId: 'c1', course: {} } };

    beforeEach(() => {
      prisma.lesson.findUnique.mockResolvedValue(lesson);
      prisma.courseDripConfig.findUnique.mockResolvedValue({ requireModuleCompletion: true });
    });

    it('blocks a lesson in a locked module and names the blocking module', async () => {
      prisma.enrollment.findUnique.mockResolvedValue({
        id: 'e1',
        dripUnlocks: [{ unlockAt: new Date(0), isOverridden: false }],
      });

      const err = await service.validateLessonAccess('s1', 'l4').catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as ForbiddenException).getResponse()).toEqual(
        expect.objectContaining({ error: 'Module Locked', blockingModuleId: 'm1' }),
      );
    });

    it('lets an instructor override through', async () => {
      prisma.enrollment.findUnique.mockResolvedValue({
        id: 'e1',
        dripUnlocks: [{ unlockAt: new Date(0), isOverridden: true }],
      });
      await expect(service.validateLessonAccess('s1', 'l4')).resolves.toEqual(
        expect.objectContaining({ allowed: true }),
      );
    });
  });

  it('only changes requireModuleCompletion when it is sent', async () => {
    jest.spyOn(service, 'assertCourseOwnership' as any).mockResolvedValue(undefined);

    await service.configureCourseDrip('c1', 'admin', { enabled: true });
    expect(prisma.courseDripConfig.upsert.mock.calls[0][0].update).not.toHaveProperty('requireModuleCompletion');

    await service.configureCourseDrip('c1', 'admin', { enabled: true, requireModuleCompletion: true });
    expect(prisma.courseDripConfig.upsert.mock.calls[1][0].update).toEqual(
      expect.objectContaining({ requireModuleCompletion: true }),
    );
  });
});
