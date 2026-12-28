// Issue #197: scored grading, rubrics, late penalties and gradebooks.
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { AssignmentStatus, UserRole } from '@prisma/client';

jest.mock('../notifications/notifications.service', () => ({ NotificationsService: class {} }));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { AssignmentGradingService, daysLate, latePenaltyPoints } = require('./assignment-grading.service');

const course = { id: 'C1', instructorAddress: 'GINST', instructor: { id: 'u-inst' } };
const instructor = { id: 'u-inst', role: UserRole.INSTRUCTOR, stellarAddress: 'GINST' };
const stranger = { id: 'u-x', role: UserRole.INSTRUCTOR, stellarAddress: 'GX' };
const rubric = [
  { id: 'fit', title: 'Fit', maxPoints: 60 },
  { id: 'finish', title: 'Finish', maxPoints: 40 },
];
const assignment = (over: Record<string, unknown> = {}) => ({
  id: 'a1', title: 'Hem a skirt', maxScore: 100, passingScore: 60, rubric: null, dueAt: null, latePenaltyPercent: 0,
  lesson: { module: { course } }, ...over,
});
const submission = (over: Record<string, unknown> = {}) => ({
  id: 's1', studentId: 'stu', status: AssignmentStatus.SUBMITTED, gradedAt: null,
  submittedAt: new Date('2026-12-10T12:00:00Z'), assignment: assignment(), ...over,
});

describe('grading helpers', () => {
  it('counts any started day as late', () => {
    const due = new Date('2026-12-10T00:00:00Z');
    expect(daysLate(new Date('2026-12-09T23:00:00Z'), due)).toBe(0);
    expect(daysLate(new Date('2026-12-10T00:00:01Z'), due)).toBe(1);
    expect(daysLate(new Date('2026-12-12T01:00:00Z'), due)).toBe(3);
    expect(daysLate(new Date(), null)).toBe(0);
  });

  it('caps the late penalty at the raw score', () => {
    expect(latePenaltyPoints(80, 2, 10)).toBe(16);
    expect(latePenaltyPoints(80, 20, 10)).toBe(80);
    expect(latePenaltyPoints(80, 0, 10)).toBe(0);
  });
});

describe('AssignmentGradingService (#197)', () => {
  let prisma: any;
  let tx: any;
  let notifications: any;
  let service: any;

  beforeEach(() => {
    tx = {
      assignmentSubmission: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockImplementation(() => Promise.resolve({ id: 's1' })),
      },
      assignmentGradeEvent: { create: jest.fn() },
    };
    prisma = {
      assignment: {
        findUnique: jest.fn().mockResolvedValue(assignment()),
        update: jest.fn().mockImplementation(({ data }: any) => Promise.resolve(data)),
        findMany: jest.fn(),
      },
      assignmentSubmission: { findUnique: jest.fn().mockResolvedValue(submission()), count: jest.fn().mockResolvedValue(0), findMany: jest.fn() },
      assignmentGradeEvent: { findMany: jest.fn().mockResolvedValue([]) },
      course: { findUnique: jest.fn().mockResolvedValue(course) },
      enrollment: { findMany: jest.fn(), findUnique: jest.fn() },
      $transaction: jest.fn((fn: any) => fn(tx)),
    };
    notifications = { notifyUser: jest.fn().mockResolvedValue(undefined) };
    service = new AssignmentGradingService(prisma, notifications);
  });

  describe('setGradingScheme', () => {
    it('stores a rubric whose points add up to maxScore', async () => {
      await service.setGradingScheme('a1', { rubric, latePenaltyPercent: 10 }, instructor);
      expect(prisma.assignment.update.mock.calls[0][0].data).toEqual(expect.objectContaining({ rubric, latePenaltyPercent: 10 }));
    });

    it.each([
      [{ rubric: [{ id: 'fit', title: 'Fit', maxPoints: 50 }] }, 'add up to 50'],
      [{ rubric: [rubric[0], { ...rubric[1], id: 'fit' }] }, 'unique'],
      [{ passingScore: 120 }, 'cannot exceed'],
    ])('rejects %j', async (dto, message) => {
      await expect(service.setGradingScheme('a1', dto, instructor)).rejects.toThrow(message);
    });

    it("won't change the scale once submissions are graded", async () => {
      prisma.assignmentSubmission.count.mockResolvedValue(2);
      await expect(service.setGradingScheme('a1', { maxScore: 50, passingScore: 30 }, instructor)).rejects.toBeInstanceOf(ConflictException);
      await expect(service.setGradingScheme('a1', { passingScore: 70 }, instructor)).resolves.toBeDefined();
    });

    it("refuses another instructor's assignment", async () => {
      await expect(service.setGradingScheme('a1', { passingScore: 50 }, stranger)).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('grade', () => {
    it('scores, applies the late penalty, approves when passing and records an event', async () => {
      prisma.assignmentSubmission.findUnique.mockResolvedValue(
        submission({ assignment: assignment({ dueAt: new Date('2026-12-09T00:00:00Z'), latePenaltyPercent: 5 }) }),
      );

      const result = await service.grade('s1', { score: 80, feedback: 'Good' }, instructor);

      // 2 started days late × 5% of 80 = 8 points
      const data = tx.assignmentSubmission.updateMany.mock.calls[0][0].data;
      expect(data).toEqual(expect.objectContaining({ status: AssignmentStatus.APPROVED, rawScore: 80, latePenalty: 8, score: 72, gradedBy: 'u-inst' }));
      expect(tx.assignmentSubmission.updateMany.mock.calls[0][0].where).toEqual({
        id: 's1', status: AssignmentStatus.SUBMITTED, submittedAt: new Date('2026-12-10T12:00:00Z'),
      });
      expect(tx.assignmentGradeEvent.create.mock.calls[0][0].data).toEqual(expect.objectContaining({ score: 72, passed: true, regradeReason: null }));
      expect(result).toEqual(expect.objectContaining({ passed: true, daysLate: 2 }));
      expect(notifications.notifyUser.mock.calls[0][3]).toContain('72/100 (−8 late)');
    });

    it('rejects (asks for revision) below the passing score', async () => {
      await service.grade('s1', { score: 59.5, feedback: 'Close' }, instructor);
      expect(tx.assignmentSubmission.updateMany.mock.calls[0][0].data.status).toBe(AssignmentStatus.REJECTED);
    });

    it('sums rubric scores and validates each criterion', async () => {
      prisma.assignmentSubmission.findUnique.mockResolvedValue(submission({ assignment: assignment({ rubric }) }));
      await service.grade('s1', { rubricScores: [{ criterionId: 'fit', points: 50 }, { criterionId: 'finish', points: 30 }], feedback: 'ok' }, instructor);
      expect(tx.assignmentSubmission.updateMany.mock.calls[0][0].data.score).toBe(80);

      for (const bad of [
        { rubricScores: [{ criterionId: 'fit', points: 50 }] },
        { rubricScores: [{ criterionId: 'fit', points: 61 }, { criterionId: 'finish', points: 1 }] },
        { rubricScores: [{ criterionId: 'nope', points: 1 }, { criterionId: 'finish', points: 1 }] },
        { score: 80 },
      ]) {
        await expect(service.grade('s1', { ...bad, feedback: 'x' }, instructor)).rejects.toBeInstanceOf(BadRequestException);
      }
    });

    it('rejects a score above maxScore', async () => {
      await expect(service.grade('s1', { score: 101, feedback: 'x' }, instructor)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('needs a reason to regrade, and records it', async () => {
      prisma.assignmentSubmission.findUnique.mockResolvedValue(
        submission({ status: AssignmentStatus.APPROVED, gradedAt: new Date() }),
      );
      await expect(service.grade('s1', { score: 90, feedback: 'x' }, instructor)).rejects.toBeInstanceOf(ConflictException);

      await service.grade('s1', { score: 90, feedback: 'x', regradeReason: 'Missed a criterion' }, instructor);
      expect(tx.assignmentGradeEvent.create.mock.calls[0][0].data.regradeReason).toBe('Missed a criterion');
      expect(tx.assignmentSubmission.updateMany.mock.calls[0][0].where.status).toBe(AssignmentStatus.APPROVED);
    });

    it('conflicts when the submission changed mid-grading', async () => {
      tx.assignmentSubmission.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.grade('s1', { score: 70, feedback: 'x' }, instructor)).rejects.toBeInstanceOf(ConflictException);
      expect(notifications.notifyUser).not.toHaveBeenCalled();
    });

    it('refuses non-owners and ungraded-able states', async () => {
      await expect(service.grade('s1', { score: 70, feedback: 'x' }, stranger)).rejects.toBeInstanceOf(ForbiddenException);
      prisma.assignmentSubmission.findUnique.mockResolvedValue(submission({ status: AssignmentStatus.PENDING }));
      await expect(service.grade('s1', { score: 70, feedback: 'x' }, instructor)).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('gradebook', () => {
    beforeEach(() => {
      prisma.assignment.findMany.mockResolvedValue([
        { id: 'a1', title: 'A1', lessonId: 'l1', maxScore: 100, passingScore: 60, dueAt: null },
        { id: 'a2', title: '=cmd()', lessonId: 'l2', maxScore: 50, passingScore: 25, dueAt: null },
      ]);
      prisma.enrollment.findMany.mockResolvedValue([
        { studentId: 'stu1', student: { name: 'Ada', stellarAddress: 'G1' } },
        { studentId: 'stu2', student: { name: 'Bo, Jr', stellarAddress: 'G2' } },
      ]);
      prisma.assignmentSubmission.findMany.mockResolvedValue([
        { assignmentId: 'a1', studentId: 'stu1', status: AssignmentStatus.APPROVED, score: 90, gradedAt: new Date() },
        { assignmentId: 'a2', studentId: 'stu1', status: AssignmentStatus.REJECTED, score: 20, gradedAt: new Date() },
        { assignmentId: 'a1', studentId: 'stu2', status: AssignmentStatus.SUBMITTED, score: null, gradedAt: null },
      ]);
    });

    it('builds per-student averages and class stats', async () => {
      const book = await service.getGradebook('C1', instructor);
      const [ada, bo] = book.students;
      expect(ada).toEqual(expect.objectContaining({ averagePercent: 73.33, passedCount: 1, missingCount: 0 }));
      expect(bo).toEqual(expect.objectContaining({ averagePercent: null, missingCount: 1 }));
      expect(book.stats).toEqual({ students: 2, awaitingReview: 1, classAveragePercent: 73.33 });
    });

    it('exports CSV with escaping and formula-injection guard', async () => {
      const csv = await service.exportGradebookCsv('C1', instructor);
      const lines = csv.trim().split('\n');
      expect(lines[0]).toContain("'=cmd() (/50)");
      expect(lines[1]).toBe('stu1,Ada,G1,90,20,73.33,1,0');
      expect(lines[2]).toBe('stu2,"Bo, Jr",G2,,,,0,1');
    });

    it("blocks other instructors' gradebooks and unenrolled students' grades", async () => {
      await expect(service.getGradebook('C1', stranger)).rejects.toBeInstanceOf(ForbiddenException);
      prisma.enrollment.findUnique.mockResolvedValue(null);
      await expect(service.getMyGrades('C1', 'stu9')).rejects.toBeInstanceOf(ForbiddenException);
    });
  });
});
