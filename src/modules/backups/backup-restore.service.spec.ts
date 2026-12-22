// Issue #198: restore from a stored course backup, with preview and safety snapshot.
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CourseBackupStatus } from '@prisma/client';

jest.mock('./backups.service', () => ({ BackupsService: class {} }));
jest.mock('./restore.service', () => ({ RestoreService: class {} }));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { BackupRestoreService } = require('./backup-restore.service');

const coursePayload = {
  id: 'C1',
  instructorAddress: 'GINST',
  title: 'Course',
  category: 'Baking',
  price: 10,
  modules: [{ id: 'm1', title: 'M', position: 0, lessons: [{ id: 'l1', title: 'L1', position: 0 }, { id: 'l3', title: 'L3', position: 1 }] }],
};
const storedBackup = (over: Record<string, unknown> = {}) => ({
  id: 'b1',
  courseId: 'C1',
  version: 4,
  status: CourseBackupStatus.COMPLETED,
  isComplete: true,
  createdAt: new Date('2026-12-01'),
  payload: { formatVersion: '1.0.0', courseId: 'C1', course: coursePayload },
  ...over,
});

describe('BackupRestoreService (#198)', () => {
  let prisma: any;
  let backups: any;
  let restore: any;
  let service: any;

  beforeEach(() => {
    prisma = {
      courseBackup: { findUnique: jest.fn().mockResolvedValue(storedBackup()) },
      course: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'C1',
          modules: [{ id: 'm1', lessons: [{ id: 'l1' }, { id: 'l2' }] }],
        }),
      },
      lessonProgress: { count: jest.fn().mockResolvedValue(7) },
      quizQuestion: { count: jest.fn().mockResolvedValue(3) },
      assignment: { count: jest.fn().mockResolvedValue(1) },
      assignmentSubmission: { count: jest.fn().mockResolvedValue(2) },
    };
    backups = { exportCourseBackup: jest.fn().mockResolvedValue({ id: 'snap', version: 5 }) };
    restore = {
      validateBackupAgainstSchema: jest.fn().mockReturnValue([]),
      requestRestore: jest.fn().mockResolvedValue({ id: 'job-1', status: 'COMPLETED' }),
    };
    service = new BackupRestoreService(prisma, backups, restore);
  });

  it('previews what a restore would add, remove and delete', async () => {
    const preview = await service.preview('b1');

    expect(preview).toEqual(expect.objectContaining({
      courseExists: true,
      backup: { modules: 1, lessons: 2 },
      current: { modules: 1, lessons: 2 },
      lessonsKept: 1,
      lessonsAdded: 1,
      lessonsRemoved: 1,
      willDelete: { lessonProgress: 7, quizQuestions: 3, assignments: 1, assignmentSubmissions: 2 },
    }));
    expect(preview.warnings).toHaveLength(2);
    expect(prisma.lessonProgress.count).toHaveBeenCalledWith({ where: { lessonId: { in: ['l1', 'l2'] } } });
  });

  it('dry run writes nothing', async () => {
    const result = await service.restoreFromBackup('b1', 'admin', { dryRun: true });
    expect(result.dryRun).toBe(true);
    expect(backups.exportCourseBackup).not.toHaveBeenCalled();
    expect(restore.requestRestore).not.toHaveBeenCalled();
  });

  it('snapshots the current course, then restores the stored payload', async () => {
    const result = await service.restoreFromBackup('b1', 'admin', { scheduledFor: undefined });

    expect(backups.exportCourseBackup).toHaveBeenCalledWith('C1', undefined, true);
    expect(restore.requestRestore).toHaveBeenCalledWith('admin', {
      courses: [coursePayload],
      scheduledFor: undefined,
      overwriteExisting: true,
    });
    expect(result.safetyBackup).toEqual({ id: 'snap', version: 5 });
    expect(backups.exportCourseBackup.mock.invocationCallOrder[0])
      .toBeLessThan(restore.requestRestore.mock.invocationCallOrder[0]);
  });

  it('skips the snapshot for a course that no longer exists, or when asked', async () => {
    prisma.course.findUnique.mockResolvedValueOnce(null);
    const result = await service.restoreFromBackup('b1', 'admin');
    expect(result.safetyBackup).toBeNull();

    await service.restoreFromBackup('b1', 'admin', { snapshotCurrent: false });
    expect(backups.exportCourseBackup).not.toHaveBeenCalled();
  });

  it('refuses backups that fail schema validation', async () => {
    restore.validateBackupAgainstSchema.mockReturnValue([{ field: 'courses[0].status', message: 'bad' }]);
    await expect(service.restoreFromBackup('b1', 'admin')).rejects.toBeInstanceOf(BadRequestException);
    expect(restore.requestRestore).not.toHaveBeenCalled();
  });

  it.each([
    ['missing', null, NotFoundException],
    ['not completed', storedBackup({ status: 'FAILED' }), BadRequestException],
    ['unknown format', storedBackup({ payload: { formatVersion: '9.0.0', course: coursePayload } }), BadRequestException],
    ['payload for another course', storedBackup({ courseId: 'OTHER' }), BadRequestException],
  ])('rejects a %s backup', async (_label, row, error) => {
    prisma.courseBackup.findUnique.mockResolvedValue(row);
    await expect(service.preview('b1')).rejects.toBeInstanceOf(error);
  });
});
