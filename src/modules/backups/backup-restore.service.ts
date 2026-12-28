// backup-restore.service.ts — issue #198
//
// Restores a course from a backup the platform already stores (course_backups),
// instead of requiring the admin to upload the JSON again, and adds a dry-run
// preview. Restoring over an existing course deletes its modules, lessons and
// everything hanging off them (lesson progress, quiz questions, assignments),
// so the preview counts exactly what would be lost and the real restore takes
// a fresh "pre-restore" backup first, which can itself be restored to undo it.
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { CourseBackupStatus } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { BackupsService } from './backups.service';
import { RestoreService } from './restore.service';
import { RestoreCourseBackupDto } from './dto/restore-course.dto';

export const SUPPORTED_BACKUP_FORMATS = ['1.0.0'];

export interface RestoreFromBackupOptions {
  dryRun?: boolean;
  scheduledFor?: string;
  /** Defaults to true; set false to skip the pre-restore snapshot. */
  snapshotCurrent?: boolean;
}

export interface RestorePreview {
  backupId: string;
  courseId: string;
  backupVersion: number;
  backupCreatedAt: Date;
  courseExists: boolean;
  validationErrors: { field: string; message: string }[];
  backup: { modules: number; lessons: number };
  current: { modules: number; lessons: number } | null;
  /** Rows deleted by a restore over the existing course. */
  willDelete: { lessonProgress: number; quizQuestions: number; assignments: number; assignmentSubmissions: number };
  lessonsAdded: number;
  lessonsRemoved: number;
  lessonsKept: number;
  warnings: string[];
}

@Injectable()
export class BackupRestoreService {
  private readonly logger = new Logger(BackupRestoreService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly backups: BackupsService,
    private readonly restore: RestoreService,
  ) {}

  async preview(backupId: string): Promise<RestorePreview> {
    const { backup, course } = await this.loadBackup(backupId);
    const validationErrors = this.restore.validateBackupAgainstSchema([course]);

    const backupLessonIds = new Set(
      (course.modules ?? []).flatMap((m) => (m.lessons ?? []).map((l) => l.id).filter(Boolean) as string[]),
    );
    const backupLessonCount = (course.modules ?? []).reduce((n, m) => n + (m.lessons?.length ?? 0), 0);

    const existing = await this.prisma.course.findUnique({
      where: { id: course.id },
      select: { id: true, modules: { select: { id: true, lessons: { select: { id: true } } } } },
    });

    const warnings: string[] = [];
    const willDelete = { lessonProgress: 0, quizQuestions: 0, assignments: 0, assignmentSubmissions: 0 };
    let current: RestorePreview['current'] = null;
    let lessonsRemoved = 0;
    let lessonsKept = 0;

    if (existing) {
      const currentLessonIds = existing.modules.flatMap((m) => m.lessons.map((l) => l.id));
      current = { modules: existing.modules.length, lessons: currentLessonIds.length };
      lessonsKept = currentLessonIds.filter((id) => backupLessonIds.has(id)).length;
      lessonsRemoved = currentLessonIds.length - lessonsKept;

      if (currentLessonIds.length) {
        const where = { lessonId: { in: currentLessonIds } };
        const [lessonProgress, quizQuestions, assignments, assignmentSubmissions] = await Promise.all([
          this.prisma.lessonProgress.count({ where }),
          this.prisma.quizQuestion.count({ where }),
          this.prisma.assignment.count({ where }),
          this.prisma.assignmentSubmission.count({ where: { assignment: where } }),
        ]);
        Object.assign(willDelete, { lessonProgress, quizQuestions, assignments, assignmentSubmissions });
      }
      if (willDelete.lessonProgress > 0) {
        warnings.push(`${willDelete.lessonProgress} student lesson-progress record(s) will be deleted`);
      }
      if (willDelete.assignmentSubmissions > 0) {
        warnings.push(`${willDelete.assignmentSubmissions} assignment submission(s) will be deleted with their assignments`);
      }
    }
    if (!backup.isComplete) warnings.push('The backup was flagged incomplete when it was taken');

    return {
      backupId,
      courseId: course.id,
      backupVersion: backup.version,
      backupCreatedAt: backup.createdAt,
      courseExists: Boolean(existing),
      validationErrors,
      backup: { modules: course.modules?.length ?? 0, lessons: backupLessonCount },
      current,
      willDelete,
      lessonsAdded: backupLessonCount - lessonsKept,
      lessonsRemoved,
      lessonsKept,
      warnings,
    };
  }

  /**
   * Restores (or schedules restoring) a stored backup. With dryRun only the
   * preview is returned and nothing is written.
   */
  async restoreFromBackup(backupId: string, adminId: string, options: RestoreFromBackupOptions = {}) {
    const preview = await this.preview(backupId);
    if (options.dryRun) return { dryRun: true, preview };

    if (preview.validationErrors.length) {
      throw new BadRequestException({
        message: 'Backup no longer matches the current schema',
        validationErrors: preview.validationErrors,
      });
    }

    let safetyBackup: { id: string; version: number } | null = null;
    if (preview.courseExists && options.snapshotCurrent !== false) {
      const snapshot = await this.backups.exportCourseBackup(preview.courseId, undefined, true);
      safetyBackup = { id: snapshot.id, version: snapshot.version };
      this.logger.warn(
        `Pre-restore snapshot ${snapshot.id} (v${snapshot.version}) of ${preview.courseId} taken before restoring backup ${backupId}`,
      );
    }

    const { course } = await this.loadBackup(backupId);
    const job = await this.restore.requestRestore(adminId, {
      courses: [course],
      scheduledFor: options.scheduledFor,
      overwriteExisting: true,
    });

    return { dryRun: false, preview, safetyBackup, job };
  }

  private async loadBackup(backupId: string) {
    const backup = await this.prisma.courseBackup.findUnique({ where: { id: backupId } });
    if (!backup) throw new NotFoundException(`Backup ${backupId} not found`);
    if (backup.status !== CourseBackupStatus.COMPLETED) {
      throw new BadRequestException(`Backup ${backupId} is not restorable (status: ${backup.status})`);
    }

    const payload = backup.payload as { formatVersion?: string; courseId?: string; course?: RestoreCourseBackupDto } | null;
    if (!payload?.course) throw new BadRequestException(`Backup ${backupId} has no course payload`);
    if (!payload.formatVersion || !SUPPORTED_BACKUP_FORMATS.includes(payload.formatVersion)) {
      throw new BadRequestException(
        `Backup format ${payload.formatVersion ?? 'unknown'} is not supported (supported: ${SUPPORTED_BACKUP_FORMATS.join(', ')})`,
      );
    }
    if (payload.course.id !== backup.courseId) {
      throw new BadRequestException(`Backup ${backupId} payload is for course ${payload.course.id}, not ${backup.courseId}`);
    }
    return { backup, course: payload.course };
  }
}
