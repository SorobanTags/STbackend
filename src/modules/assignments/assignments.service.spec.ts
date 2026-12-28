import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { AssignmentStatus, NotificationType, UserRole } from '@prisma/client';
import { AssignmentsService } from './assignments.service';

describe('AssignmentsService grading state (issue #221)', () => {
  const submittedAt = new Date('2026-12-01T00:00:00Z');
  const assignment = {
    title: 'Sewing',
    lesson: { module: { course: { instructorAddress: 'GADDR', instructor: { id: 'inst-1' } } } },
  };
  const row = {
    id: 'sub-1',
    assignmentId: 'a-1',
    studentId: 'stu-1',
    status: AssignmentStatus.SUBMITTED,
    submittedAt,
    assignment,
  };
  const submissions = {
    findUnique: jest.fn(),
    findUniqueOrThrow: jest.fn(),
    updateMany: jest.fn(),
    create: jest.fn(),
  };
  const prisma = { assignmentSubmission: submissions, user: { findUnique: jest.fn() } };
  const notifications = { notifyUser: jest.fn() };
  let service: AssignmentsService;

  beforeEach(() => {
    jest.resetAllMocks();
    service = new AssignmentsService(prisma as any, notifications as any);
    submissions.findUnique.mockResolvedValue(row);
    submissions.findUniqueOrThrow.mockResolvedValue(row);
    prisma.user.findUnique.mockResolvedValue({ id: 'inst-1' });
  });

  describe('review', () => {
    it.each([
      [true, AssignmentStatus.APPROVED, NotificationType.ASSIGNMENT_APPROVED],
      [false, AssignmentStatus.REJECTED, NotificationType.ASSIGNMENT_REJECTED],
    ])('grades a submitted row (approved=%s)', async (approved, status, type) => {
      submissions.updateMany.mockResolvedValue({ count: 1 });

      await service.review('sub-1', 'inst-1', approved, 'note', UserRole.INSTRUCTOR);

      expect(submissions.updateMany).toHaveBeenCalledWith({
        where: { id: 'sub-1', status: AssignmentStatus.SUBMITTED, submittedAt },
        data: { status, feedback: 'note', reviewedAt: expect.any(Date) },
      });
      expect(notifications.notifyUser).toHaveBeenCalledWith(
        'stu-1', type, expect.any(String), expect.any(String), expect.any(Object),
      );
    });

    it('conflicts without notifying when the row is no longer awaiting review', async () => {
      submissions.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.review('sub-1', 'inst-1', false, 'note', UserRole.INSTRUCTOR),
      ).rejects.toThrow(ConflictException);
      expect(notifications.notifyUser).not.toHaveBeenCalled();
    });

    it('rejects an instructor who does not own the course', async () => {
      await expect(
        service.review('sub-1', 'other', true, 'note', UserRole.INSTRUCTOR),
      ).rejects.toThrow(ForbiddenException);
      expect(submissions.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('submit', () => {
    it('clears the previous verdict on resubmission', async () => {
      submissions.updateMany.mockResolvedValue({ count: 1 });

      await service.submit('stu-1', 'a-1', 'v2.jpg');

      expect(submissions.updateMany).toHaveBeenCalledWith({
        where: { assignmentId: 'a-1', studentId: 'stu-1', status: { not: AssignmentStatus.APPROVED } },
        data: expect.objectContaining({
          status: AssignmentStatus.SUBMITTED, feedback: null, reviewedAt: null,
        }),
      });
      expect(submissions.create).not.toHaveBeenCalled();
    });

    it('creates the row on first submission', async () => {
      submissions.updateMany.mockResolvedValue({ count: 0 });
      await service.submit('stu-1', 'a-1', 'v1.jpg');
      expect(submissions.create).toHaveBeenCalledTimes(1);
      expect(notifications.notifyUser).toHaveBeenCalledTimes(1);
    });

    it('refuses to reopen an approved submission', async () => {
      submissions.updateMany.mockResolvedValue({ count: 0 });
      submissions.create.mockRejectedValue({ code: 'P2002' });
      await expect(service.submit('stu-1', 'a-1', 'v2.jpg')).rejects.toThrow(ForbiddenException);
      expect(notifications.notifyUser).not.toHaveBeenCalled();
    });

    it('recovers when a concurrent first submission wins the insert', async () => {
      submissions.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
      submissions.create.mockRejectedValue({ code: 'P2002' });
      await expect(service.submit('stu-1', 'a-1', 'v1.jpg')).resolves.toBe(row);
    });

    it('returns 404 for an unknown assignment', async () => {
      submissions.updateMany.mockResolvedValue({ count: 0 });
      submissions.create.mockRejectedValue({ code: 'P2003' });
      await expect(service.submit('stu-1', 'nope', 'v1.jpg')).rejects.toThrow(NotFoundException);
    });
  });
});
