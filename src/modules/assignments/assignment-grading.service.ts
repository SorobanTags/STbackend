// assignment-grading.service.ts — issue #197
//
// Scored grading on top of the approve/reject review flow: each assignment can
// carry a max score, passing score, optional rubric, due date and late penalty.
// Grading computes the score, applies the late penalty, and sets the
// submission APPROVED (passed) or REJECTED (student may resubmit). Every grade
// and regrade is written to assignment_grade_events. Instructors get a
// gradebook per course; students see their own grades.
//
// The submit/review methods in AssignmentsService are left alone. Like the
// review flow, a grade only lands on the submission version the grader loaded
// (matched on submittedAt), so a resubmission in between is never graded blind.
import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException,
} from '@nestjs/common';
import { AssignmentStatus, EnrollmentStatus, NotificationType, Prisma, UserRole } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { GradeSubmissionDto, RubricCriterionDto, SetGradingSchemeDto } from './dto/grading.dto';

export interface GradingActor {
  id: string;
  role: UserRole | string;
  stellarAddress?: string | null;
}

type Rubric = RubricCriterionDto[];
const DAY_MS = 24 * 60 * 60 * 1000;

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Days late, counting any started day; 0 when on time or no due date. */
export function daysLate(submittedAt: Date, dueAt?: Date | null): number {
  if (!dueAt) return 0;
  const late = submittedAt.getTime() - dueAt.getTime();
  return late > 0 ? Math.ceil(late / DAY_MS) : 0;
}

/** Points deducted: penalty% of the raw score per day late, capped at the raw score. */
export function latePenaltyPoints(rawScore: number, days: number, percentPerDay: number): number {
  if (days <= 0 || percentPerDay <= 0) return 0;
  return round2(Math.min(rawScore, rawScore * (percentPerDay / 100) * days));
}

@Injectable()
export class AssignmentGradingService {
  private readonly logger = new Logger(AssignmentGradingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  // ----------------------------------------------------------
  // Scheme
  // ----------------------------------------------------------

  async setGradingScheme(assignmentId: string, dto: SetGradingSchemeDto, actor: GradingActor) {
    const assignment = await this.loadAssignment(assignmentId);
    this.assertCanManage(assignment.lesson.module.course, actor);

    const maxScore = dto.maxScore ?? assignment.maxScore;
    const passingScore = dto.passingScore ?? assignment.passingScore;
    if (passingScore > maxScore) {
      throw new BadRequestException(`passingScore (${passingScore}) cannot exceed maxScore (${maxScore})`);
    }

    let rubric: Rubric | null | undefined;
    if (dto.rubric !== undefined) {
      rubric = dto.rubric.length ? dto.rubric : null;
    }
    const effectiveRubric = rubric === undefined ? (assignment.rubric as unknown as Rubric | null) : rubric;
    if (effectiveRubric?.length) {
      const ids = new Set(effectiveRubric.map((c) => c.id));
      if (ids.size !== effectiveRubric.length) throw new BadRequestException('Rubric criterion ids must be unique');
      const total = effectiveRubric.reduce((n, c) => n + c.maxPoints, 0);
      if (total !== maxScore) {
        throw new BadRequestException(`Rubric points add up to ${total} but maxScore is ${maxScore}`);
      }
    }

    const graded = await this.prisma.assignmentSubmission.count({ where: { assignmentId, gradedAt: { not: null } } });
    if (graded > 0 && (dto.maxScore !== undefined || dto.rubric !== undefined)) {
      throw new ConflictException(
        `${graded} submission(s) are already graded against the current scale; maxScore and rubric can't change`,
      );
    }

    return this.prisma.assignment.update({
      where: { id: assignmentId },
      data: {
        maxScore,
        passingScore,
        ...(rubric !== undefined ? { rubric: rubric === null ? Prisma.DbNull : (rubric as unknown as Prisma.InputJsonValue) } : {}),
        ...(dto.dueAt !== undefined ? { dueAt: dto.dueAt === null ? null : new Date(dto.dueAt) } : {}),
        ...(dto.latePenaltyPercent !== undefined ? { latePenaltyPercent: dto.latePenaltyPercent } : {}),
      },
      select: {
        id: true, maxScore: true, passingScore: true, rubric: true, dueAt: true, latePenaltyPercent: true,
      },
    });
  }

  // ----------------------------------------------------------
  // Grade
  // ----------------------------------------------------------

  async grade(submissionId: string, dto: GradeSubmissionDto, actor: GradingActor) {
    const submission = await this.prisma.assignmentSubmission.findUnique({
      where: { id: submissionId },
      include: { assignment: { include: { lesson: { include: { module: { include: { course: { include: { instructor: { select: { id: true } } } } } } } } } } },
    });
    if (!submission) throw new NotFoundException('Submission not found');
    const { assignment } = submission;
    this.assertCanManage(assignment.lesson.module.course, actor);

    const isRegrade = submission.gradedAt !== null;
    if (submission.status === AssignmentStatus.PENDING) {
      throw new BadRequestException('Nothing has been submitted yet');
    }
    if (isRegrade && submission.status !== AssignmentStatus.SUBMITTED && !dto.regradeReason) {
      throw new ConflictException('Submission is already graded; send regradeReason to change the grade');
    }
    if (!isRegrade && submission.status !== AssignmentStatus.SUBMITTED) {
      throw new ConflictException('Submission is not awaiting review');
    }

    const { rawScore, rubricScores } = this.computeRawScore(assignment.maxScore, assignment.rubric as unknown as Rubric | null, dto);
    const days = daysLate(submission.submittedAt, assignment.dueAt);
    const penalty = latePenaltyPoints(rawScore, days, assignment.latePenaltyPercent);
    const score = round2(rawScore - penalty);
    const passed = score >= assignment.passingScore;
    const now = new Date();

    const updated = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.assignmentSubmission.updateMany({
        where: { id: submissionId, status: submission.status, submittedAt: submission.submittedAt },
        data: {
          status: passed ? AssignmentStatus.APPROVED : AssignmentStatus.REJECTED,
          feedback: dto.feedback,
          reviewedAt: now,
          score,
          rawScore,
          latePenalty: penalty,
          rubricScores: rubricScores ? (rubricScores as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
          gradedBy: actor.id,
          gradedAt: now,
        },
      });
      if (count === 0) throw new ConflictException('Submission changed while you were grading — reload and try again');

      await tx.assignmentGradeEvent.create({
        data: {
          submissionId,
          gradedBy: actor.id,
          score,
          rawScore,
          latePenalty: penalty,
          rubricScores: rubricScores ? (rubricScores as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
          feedback: dto.feedback,
          passed,
          regradeReason: isRegrade ? dto.regradeReason ?? null : null,
        },
      });
      return tx.assignmentSubmission.findUniqueOrThrow({ where: { id: submissionId } });
    });

    const scoreText = `${score}/${assignment.maxScore}${penalty > 0 ? ` (−${penalty} late)` : ''}`;
    await this.notifications.notifyUser(
      submission.studentId,
      passed ? NotificationType.ASSIGNMENT_APPROVED : NotificationType.ASSIGNMENT_REJECTED,
      isRegrade ? 'Assignment regraded' : passed ? 'Assignment passed! 🎉' : 'Assignment needs revision',
      `"${assignment.title}": ${scoreText}. ${dto.feedback}`,
      { assignmentId: assignment.id, submissionId, score, maxScore: assignment.maxScore, passed },
    );

    return { ...updated, passed, daysLate: days, maxScore: assignment.maxScore, passingScore: assignment.passingScore };
  }

  private computeRawScore(maxScore: number, rubric: Rubric | null, dto: GradeSubmissionDto) {
    if (rubric?.length) {
      if (!dto.rubricScores?.length) throw new BadRequestException('This assignment is graded by rubric: send rubricScores');
      if (dto.score !== undefined) throw new BadRequestException('Send rubricScores or score, not both');
      const byId = new Map(rubric.map((c) => [c.id, c]));
      const seen = new Set<string>();
      for (const entry of dto.rubricScores) {
        const criterion = byId.get(entry.criterionId);
        if (!criterion) throw new BadRequestException(`Unknown rubric criterion "${entry.criterionId}"`);
        if (seen.has(entry.criterionId)) throw new BadRequestException(`Criterion "${entry.criterionId}" scored twice`);
        if (entry.points > criterion.maxPoints) {
          throw new BadRequestException(`"${criterion.title}" is out of ${criterion.maxPoints}, got ${entry.points}`);
        }
        seen.add(entry.criterionId);
      }
      const missing = rubric.filter((c) => !seen.has(c.id)).map((c) => c.id);
      if (missing.length) throw new BadRequestException(`Missing scores for: ${missing.join(', ')}`);
      return { rawScore: round2(dto.rubricScores.reduce((n, e) => n + e.points, 0)), rubricScores: dto.rubricScores };
    }

    if (dto.rubricScores?.length) throw new BadRequestException('This assignment has no rubric: send score');
    if (dto.score === undefined) throw new BadRequestException('score is required');
    if (dto.score > maxScore) throw new BadRequestException(`score cannot exceed maxScore (${maxScore})`);
    return { rawScore: round2(dto.score), rubricScores: null };
  }

  // ----------------------------------------------------------
  // Read
  // ----------------------------------------------------------

  async getGradeHistory(submissionId: string, actor: GradingActor) {
    const submission = await this.prisma.assignmentSubmission.findUnique({
      where: { id: submissionId },
      include: { assignment: { include: { lesson: { include: { module: { include: { course: { include: { instructor: { select: { id: true } } } } } } } } } } },
    });
    if (!submission) throw new NotFoundException('Submission not found');
    if (submission.studentId !== actor.id) this.assertCanManage(submission.assignment.lesson.module.course, actor);

    return this.prisma.assignmentGradeEvent.findMany({ where: { submissionId }, orderBy: { createdAt: 'asc' } });
  }

  /** Instructor gradebook: one row per active/completed student, one cell per assignment. */
  async getGradebook(courseId: string, actor: GradingActor) {
    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
      include: { instructor: { select: { id: true } } },
    });
    if (!course) throw new NotFoundException('Course not found');
    this.assertCanManage(course, actor);

    const [assignments, enrollments] = await Promise.all([
      this.courseAssignments(courseId),
      this.prisma.enrollment.findMany({
        where: { courseId, status: { in: [EnrollmentStatus.ACTIVE, EnrollmentStatus.COMPLETED] } },
        select: { studentId: true, student: { select: { name: true, stellarAddress: true } } },
        orderBy: { enrolledAt: 'asc' },
      }),
    ]);
    const submissions = assignments.length
      ? await this.prisma.assignmentSubmission.findMany({
          where: { assignmentId: { in: assignments.map((a) => a.id) } },
          select: { assignmentId: true, studentId: true, status: true, score: true, submittedAt: true, gradedAt: true },
        })
      : [];
    const byStudent = new Map<string, typeof submissions>();
    for (const s of submissions) byStudent.set(s.studentId, [...(byStudent.get(s.studentId) ?? []), s]);

    const students = enrollments.map((e) => {
      const summary = this.summarize(assignments, byStudent.get(e.studentId) ?? []);
      return { studentId: e.studentId, name: e.student?.name ?? null, stellarAddress: e.student?.stellarAddress ?? null, ...summary };
    });

    const graded = students.filter((s) => s.averagePercent !== null);
    return {
      courseId,
      assignments: assignments.map((a) => ({
        id: a.id, title: a.title, lessonId: a.lessonId, maxScore: a.maxScore, passingScore: a.passingScore, dueAt: a.dueAt,
      })),
      students,
      stats: {
        students: students.length,
        awaitingReview: submissions.filter((s) => s.status === AssignmentStatus.SUBMITTED).length,
        classAveragePercent: graded.length
          ? round2(graded.reduce((n, s) => n + (s.averagePercent as number), 0) / graded.length)
          : null,
      },
    };
  }

  /** A student's own grades in one course. */
  async getMyGrades(courseId: string, studentId: string) {
    const enrolled = await this.prisma.enrollment.findUnique({
      where: { studentId_courseId: { studentId, courseId } },
      select: { id: true },
    });
    if (!enrolled) throw new ForbiddenException('You are not enrolled in this course');

    const assignments = await this.courseAssignments(courseId);
    const submissions = assignments.length
      ? await this.prisma.assignmentSubmission.findMany({
          where: { studentId, assignmentId: { in: assignments.map((a) => a.id) } },
          select: {
            assignmentId: true, studentId: true, status: true, score: true, rawScore: true, latePenalty: true,
            rubricScores: true, feedback: true, submittedAt: true, gradedAt: true,
          },
        })
      : [];
    return { courseId, ...this.summarize(assignments, submissions, true) };
  }

  /** Gradebook as CSV, for spreadsheets. */
  async exportGradebookCsv(courseId: string, actor: GradingActor): Promise<string> {
    const book = await this.getGradebook(courseId, actor);
    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; // block spreadsheet formula injection
      return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const header = ['studentId', 'name', 'stellarAddress', ...book.assignments.map((a) => `${a.title} (/${a.maxScore})`), 'averagePercent', 'passed', 'missing'];
    const rows = book.students.map((s) => [
      s.studentId, s.name, s.stellarAddress,
      ...book.assignments.map((a) => s.grades.find((g) => g.assignmentId === a.id)?.score ?? ''),
      s.averagePercent, s.passedCount, s.missingCount,
    ]);
    return [header, ...rows].map((r) => r.map(esc).join(',')).join('\n') + '\n';
  }

  private courseAssignments(courseId: string) {
    return this.prisma.assignment.findMany({
      where: { lesson: { module: { courseId } } },
      select: { id: true, title: true, lessonId: true, maxScore: true, passingScore: true, dueAt: true },
      orderBy: [{ lesson: { module: { position: 'asc' } } }, { lesson: { position: 'asc' } }],
    });
  }

  private summarize(
    assignments: { id: string; title: string; maxScore: number; passingScore: number; dueAt: Date | null }[],
    submissions: { assignmentId: string; status: AssignmentStatus; score: number | null; gradedAt: Date | null; [k: string]: unknown }[],
    includeDetail = false,
  ) {
    const byAssignment = new Map(submissions.map((s) => [s.assignmentId, s]));
    let earned = 0;
    let possible = 0;
    let passedCount = 0;
    let missingCount = 0;

    const grades = assignments.map((a) => {
      const s = byAssignment.get(a.id);
      const graded = Boolean(s?.gradedAt) && s?.score !== null && s?.score !== undefined;
      if (graded) {
        earned += s!.score as number;
        possible += a.maxScore;
        if ((s!.score as number) >= a.passingScore) passedCount++;
      } else if (!s || s.status === AssignmentStatus.PENDING) {
        missingCount++;
      }
      const base = {
        assignmentId: a.id,
        title: a.title,
        maxScore: a.maxScore,
        status: s?.status ?? AssignmentStatus.PENDING,
        score: graded ? (s!.score as number) : null,
        percent: graded ? round2(((s!.score as number) / a.maxScore) * 100) : null,
        passed: graded ? (s!.score as number) >= a.passingScore : null,
      };
      if (!includeDetail) return base;
      return {
        ...base,
        dueAt: a.dueAt,
        rawScore: (s?.rawScore as number | null) ?? null,
        latePenalty: (s?.latePenalty as number | null) ?? null,
        rubricScores: s?.rubricScores ?? null,
        feedback: (s?.feedback as string | null) ?? null,
        submittedAt: (s?.submittedAt as Date | undefined) ?? null,
        gradedAt: s?.gradedAt ?? null,
      };
    });

    return {
      grades,
      averagePercent: possible > 0 ? round2((earned / possible) * 100) : null,
      passedCount,
      missingCount,
    };
  }

  // ----------------------------------------------------------
  // Helpers
  // ----------------------------------------------------------

  private async loadAssignment(assignmentId: string) {
    const assignment = await this.prisma.assignment.findUnique({
      where: { id: assignmentId },
      include: { lesson: { include: { module: { include: { course: { include: { instructor: { select: { id: true } } } } } } } } },
    });
    if (!assignment) throw new NotFoundException('Assignment not found');
    return assignment;
  }

  /** Same rule as AssignmentsService: admin, or the course's instructor (by wallet or user id). */
  private assertCanManage(course: { instructorAddress: string; instructor?: { id: string } | null }, actor: GradingActor) {
    if (actor.role === UserRole.ADMIN) return;
    const ownsByWallet = Boolean(actor.stellarAddress) && actor.stellarAddress === course.instructorAddress;
    const ownsById = course.instructor?.id === actor.id || course.instructorAddress === actor.id;
    if (!ownsByWallet && !ownsById) {
      throw new ForbiddenException('You are not authorized to grade assignments for this course');
    }
  }
}
