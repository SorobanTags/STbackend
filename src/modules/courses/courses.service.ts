import {
  Injectable, NotFoundException, ForbiddenException,
  ConflictException, Logger, BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { FeeCalculatorService } from '../billing/fee-calculator.service';
import { SearchService, CourseSearchDocument } from '../search/search.service';
import { CacheService } from '../../common/cache/cache.service';
import { CourseStatus, EnrollmentStatus, NotificationType, UserRole } from '@prisma/client';
import { CreateCourseDto } from './dto/create-course.dto';
import { UpdateCourseDto, UPDATABLE_COURSE_FIELDS } from './dto/update-course.dto';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { paginate } from '../../common/dto/paginated';

/** The authenticated caller, as put on the request by JwtStrategy. */
export interface CourseActor {
  id: string;
  role: UserRole | string;
  stellarAddress?: string | null;
}

export const DEFAULT_PLATFORM_FEE_PERCENT = 20;

/** Statuses an instructor may soft-delete their own course from. */
const INSTRUCTOR_DELETABLE = [CourseStatus.DRAFT, CourseStatus.PENDING, CourseStatus.ARCHIVED] as CourseStatus[];
import { SetPrerequisitesDto } from './dto/set-prerequisites.dto';

@Injectable()
export class CoursesService {
  private readonly logger = new Logger(CoursesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly feeCalculator: FeeCalculatorService,
    private readonly searchService: SearchService,
    private readonly cache: CacheService,
  ) {}

  /** Issue #92 — invalidate cached course listings/categories on content updates. */
  private async invalidateCourseCaches(): Promise<void> {
    await Promise.all([
      this.cache.invalidateNamespace('courses:list'),
      this.cache.invalidateNamespace('courses:categories'),
      this.cache.invalidateNamespace('courses:detail'),
    ]);
  }

  // ----------------------------------------------------------
  // CREATE
  // ----------------------------------------------------------

  /**
   * Instructor creates a course draft in the backend DB.
   * The course starts as DRAFT until the instructor submits it for review.
   * On submission, status becomes PENDING and admin is notified.
   *
   * Does NOT index into search — only ACTIVE courses are searchable.
   */
  async create(
    instructorId: string,
    instructorAddress: string | null | undefined,
    dto: CreateCourseDto,
    role: UserRole | string = UserRole.INSTRUCTOR,
  ) {
    // Course.instructorAddress is a required FK to User.stellarAddress (#184).
    if (!instructorAddress) {
      throw new BadRequestException('Link a Stellar wallet to your account before creating a course');
    }
    // Includes soft-deleted courses: ids are on-chain and can't be reused.
    const existing = await this.prisma.course.findUnique({ where: { id: dto.courseId } });
    if (existing) throw new ConflictException(`Course ID ${dto.courseId} already exists`);

    // The platform fee is a commercial term set by admins, not by instructors (#184).
    const platformFeePercent =
      role === UserRole.ADMIN ? dto.platformFeePercent ?? DEFAULT_PLATFORM_FEE_PERCENT : DEFAULT_PLATFORM_FEE_PERCENT;

    const course = await this.prisma.course.create({
      data: {
        id:                 dto.courseId,
        instructorAddress,
        title:              dto.title,
        description:        dto.description,
        category:           dto.category,
        level:              dto.level ?? 'Beginner',
        language:           dto.language ?? 'English',
        thumbnailUrl:       dto.thumbnailUrl,
        previewVideoUrl:    dto.previewVideoUrl,
        price:              dto.price,
        platformFeePercent,
        status:             CourseStatus.DRAFT,
      },
    });

    this.logger.log(`Course created (draft): ${course.id} by ${instructorAddress}`);
    await this.invalidateCourseCaches();
    return course;
  }

  // ----------------------------------------------------------
  // SUBMIT FOR REVIEW
  // ----------------------------------------------------------

  /**
   * Instructor submits a DRAFT course for admin review → PENDING.
   * Called after the instructor has also registered the course on-chain.
   */
  async submitForReview(courseId: string, instructorId: string, txHash?: string) {
    const course = await this.findOne(courseId);

    if (course.status !== CourseStatus.DRAFT) {
      throw new ForbiddenException('Only DRAFT courses can be submitted for review');
    }

    const updated = await this.prisma.course.update({
      where: { id: courseId },
      data: { status: CourseStatus.PENDING, txHash: txHash ?? course.txHash },
    });

    await this.invalidateCourseCaches();

    // Notify all admins (simplified — notify the single admin address)
    this.logger.log(`Course ${courseId} submitted for review`);
    return updated;
  }

  // ----------------------------------------------------------
  // APPROVE / REJECT (admin)
  // ----------------------------------------------------------

  async approve(courseId: string, adminId: string) {
    const course = await this.findOne(courseId);
    if (course.status !== CourseStatus.PENDING) {
      throw new ForbiddenException('Only PENDING courses can be approved');
    }

    const updated = await this.prisma.course.update({
      where: { id: courseId },
      data: { status: CourseStatus.ACTIVE, approvedAt: new Date() },
    });

    await this.invalidateCourseCaches();

    // Index the approved course into the search engine
    await this.indexCourseForSearch(updated.id);
    this.logger.log(`Course ${courseId} approved by admin ${adminId}`);

    // Notify instructor
    const instructor = await this.prisma.user.findUnique({
      where: { stellarAddress: course.instructorAddress },
    });
    if (instructor) {
      await this.notifications.notifyUser(
        instructor.id,
        NotificationType.COURSE_APPROVED,
        'Your course has been approved!',
        `"${course.title}" is now live on SorobanLard. Students can start enrolling.`,
        { courseId },
      );
    }

    this.logger.log(`Course approved: ${courseId}`);
    return updated;
  }

  async reject(courseId: string, adminId: string, reason: string) {
    const course = await this.findOne(courseId);
    if (course.status !== CourseStatus.PENDING) {
      throw new ForbiddenException('Only PENDING courses can be rejected');
    }

    const updated = await this.prisma.course.update({
      where: { id: courseId },
      data: { status: CourseStatus.DRAFT },
    });

    const instructor = await this.prisma.user.findUnique({
      where: { stellarAddress: course.instructorAddress },
    });
    if (instructor) {
      await this.notifications.notifyUser(
        instructor.id,
        NotificationType.COURSE_REJECTED,
        'Course review feedback',
        `Your course "${course.title}" needs some changes before approval. Reason: ${reason}`,
        { courseId, reason },
      );
    }

    await this.invalidateCourseCaches();
    return updated;
  }

  // ----------------------------------------------------------
  // READ
  // ----------------------------------------------------------

  async findAll(filters: {
    category?: string;
    level?: string;
    status?: CourseStatus;
    instructorAddress?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) {
    const { category, level, status, instructorAddress, search, page = 1, limit = 20 } = filters;
    const pageNum = Math.max(1, Number(page) || 1);
    const limitNum = Math.max(1, Math.min(100, Number(limit) || 20));

    const where: any = { deletedAt: null };
    if (category)          where.category = category;
    if (level)             where.level = level;
    if (status)            where.status = status;
    if (instructorAddress) where.instructorAddress = instructorAddress;
    if (search) {
      where.OR = [
        { title: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [courses, total] = await this.prisma.$transaction([
      this.prisma.course.findMany({
        where,
        include: {
          instructor: { select: { name: true, stellarAddress: true, avatarUrl: true } },
          _count:     { select: { enrollments: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (pageNum - 1) * limitNum,
        take: limitNum,
      }),
      this.prisma.course.count({ where }),
    ]);

    const pageCount = Math.ceil(total / limitNum);
    return {
      data: courses,
      meta: {
        total,
        page: pageNum,
        limit: limitNum,
        pageCount,
        totalPages: pageCount,
      },
    };
  }

  async findOne(id: string) {
    const course = await this.prisma.course.findFirst({
      where: { id, deletedAt: null },
      include: {
        instructor: { select: { name: true, stellarAddress: true, avatarUrl: true, bio: true } },
        modules: {
          orderBy: { position: 'asc' },
          include: {
            lessons: { orderBy: { position: 'asc' } },
          },
        },
        _count: { select: { enrollments: true } },
      },
    });
    if (!course) throw new NotFoundException(`Course ${id} not found`);
    return course;
  }

  async getCategories() {
    const categories = await this.prisma.course.groupBy({
      by: ['category'],
      where: { status: CourseStatus.ACTIVE, deletedAt: null },
      _count: { category: true },
      orderBy: { _count: { category: 'desc' } },
    });
    return categories.map((c) => ({ name: c.category, count: c._count.category }));
  }

  async update(courseId: string, actor: CourseActor, dto: UpdateCourseDto) {
    const course = await this.findOne(courseId);
    this.assertCanManage(course, actor);
    if (course.status === CourseStatus.ARCHIVED) {
      throw new ForbiddenException('Cannot update an archived course');
    }

    // Copy only editable fields, even if a caller bypasses DTO whitelisting (#184).
    const data: Record<string, unknown> = {};
    for (const field of UPDATABLE_COURSE_FIELDS) {
      if (dto[field] !== undefined) data[field] = dto[field];
    }
    if (Object.keys(data).length === 0) {
      throw new BadRequestException('No updatable fields provided');
    }

    const updated = await this.prisma.course.update({ where: { id: courseId }, data });

    // Re-index if the course is active (search index should reflect changes)
    if (updated.status === CourseStatus.ACTIVE) {
      await this.indexCourseForSearch(courseId);
    }

    await this.invalidateCourseCaches();

    return updated;
  }

  // ----------------------------------------------------------
  // SOFT DELETE (#205)
  // ----------------------------------------------------------

  /** Admins, or the instructor who owns the course. */
  private assertCanManage(course: { instructorAddress: string }, actor: CourseActor) {
    if (actor.role === UserRole.ADMIN) return;
    if (!actor.stellarAddress || actor.stellarAddress !== course.instructorAddress) {
      throw new ForbiddenException('You can only manage your own courses');
    }
  }

  /**
   * Soft-deletes a course: it disappears from the catalog, detail, checkout
   * and search, but the row (and its enrollments) stay so it can be restored.
   * Instructors may delete their own DRAFT / PENDING / ARCHIVED courses with no
   * active students; admins may delete any course.
   */
  async remove(courseId: string, actor: CourseActor) {
    const course = await this.prisma.course.findFirst({ where: { id: courseId, deletedAt: null } });
    if (!course) throw new NotFoundException(`Course ${courseId} not found`);
    this.assertCanManage(course, actor);

    if (actor.role !== UserRole.ADMIN) {
      if (!INSTRUCTOR_DELETABLE.includes(course.status)) {
        throw new ForbiddenException(`A ${course.status} course can't be deleted; archive it first`);
      }
      const active = await this.prisma.enrollment.count({
        where: { courseId, status: EnrollmentStatus.ACTIVE },
      });
      if (active > 0) {
        throw new ConflictException(`Course has ${active} active enrollment(s); contact an admin`);
      }
    }

    const deleted = await this.prisma.course.update({
      where: { id: courseId },
      data: { deletedAt: new Date(), deletedBy: actor.id },
    });
    await this.searchService.removeCourse(courseId).catch((err: Error) =>
      this.logger.error(`Failed to remove deleted course ${courseId} from search: ${err.message}`),
    );
    await this.invalidateCourseCaches();
    this.logger.warn(`Course ${courseId} soft-deleted by ${actor.id}`);
    return { id: deleted.id, deletedAt: deleted.deletedAt };
  }

  /** Admin: undo a soft delete. Active courses go back into search. */
  async restore(courseId: string, adminId: string) {
    const course = await this.prisma.course.findUnique({ where: { id: courseId } });
    if (!course) throw new NotFoundException(`Course ${courseId} not found`);
    if (!course.deletedAt) throw new ConflictException(`Course ${courseId} is not deleted`);

    const restored = await this.prisma.course.update({
      where: { id: courseId },
      data: { deletedAt: null, deletedBy: null },
    });
    if (restored.status === CourseStatus.ACTIVE) await this.indexCourseForSearch(courseId);
    await this.invalidateCourseCaches();
    this.logger.log(`Course ${courseId} restored by ${adminId}`);
    return restored;
  }

  /** Admin: soft-deleted courses, most recently deleted first. */
  async findDeleted(pagination: PaginationQueryDto = {}) {
    return paginate(
      this.prisma.course,
      { where: { deletedAt: { not: null } }, orderBy: { deletedAt: 'desc' } },
      pagination,
    );
  }

  // ----------------------------------------------------------
  // CHECKOUT
  // ----------------------------------------------------------

  /** Computes the platform fee + regional tax breakdown for checkout. */
  async getCheckoutBreakdown(courseId: string, region?: string) {
    const course = await this.prisma.course.findFirst({
      where: { id: courseId, deletedAt: null },
      select: { id: true, title: true, price: true, platformFeePercent: true },
    });
    if (!course) throw new NotFoundException(`Course ${courseId} not found`);

    return {
      courseId: course.id,
      courseTitle: course.title,
      ...(await this.feeCalculator.computeBreakdown({
        coursePrice: Number(course.price),
        platformFeePercent: course.platformFeePercent,
        region,
      })),
    };
  }

  async updateStats(courseId: string, delta: { enrollments?: number; revenue?: number }) {
    await this.findOne(courseId);
    const updated = await this.prisma.course.update({
      where: { id: courseId },
      data: {
        totalEnrollments: { increment: delta.enrollments ?? 0 },
        totalRevenue:     { increment: delta.revenue ?? 0 },
      },
    });
    await this.invalidateCourseCaches();
    return updated;
  }

  // ----------------------------------------------------------
  // SEARCH INDEX HELPERS
  // ----------------------------------------------------------

  /**
   * Builds a search document from the course in the database and
   * syncs it to the Meilisearch index.
   */
  private async indexCourseForSearch(courseId: string): Promise<void> {
    try {
      const course = await this.prisma.course.findUnique({
        where: { id: courseId },
        include: {
          instructor: { select: { name: true } },
        },
      });

      if (!course) {
        this.logger.warn(`Cannot index course ${courseId}: not found`);
        return;
      }

      const doc: CourseSearchDocument = {
        id: course.id,
        title: course.title,
        description: course.description ?? '',
        category: course.category,
        level: course.level,
        language: course.language,
        instructorAddress: course.instructorAddress,
        instructorName: course.instructor?.name ?? '',
        price: Number(course.price),
        avgRating: course.avgRating,
        totalEnrollments: course.totalEnrollments,
        totalReviews: course.totalReviews,
        thumbnailUrl: course.thumbnailUrl ?? '',
        status: course.status,
        lastIndexedAt: 0, // will be set by searchService.indexCourse
      };

      await this.searchService.indexCourse(doc);
    } catch (err) {
      this.logger.error(
        `Failed to index course ${courseId} for search: ${(err as Error).message}`,
      );
    }
  }

  // ----------------------------------------------------------
  // COURSE PREREQUISITES (issue #24)
  // ----------------------------------------------------------

  /**
   * Lists the prerequisites configured for a course — public read used by
   * the catalog and by the enrollment pre-check feedback endpoint.
   */
  async getPrerequisites(courseId: string) {
    await this.findOne(courseId);
    const rows = await this.prisma.coursePrerequisite.findMany({
      where: { courseId },
      orderBy: { prerequisiteId: 'asc' },
      include: {
        prerequisite: {
          select: {
            id: true, title: true, category: true, level: true,
            thumbnailUrl: true, status: true, totalLessons: true,
          },
        },
      },
    });
    return rows.map((r) => r.prerequisite);
  }

  /**
   * Replaces the full prerequisite list of a course (PUT semantics).
   * Guards against self-reference, unknown IDs and cycles so that multiple
   * chains can coexist while the overall graph stays acyclic.
   */
  async setPrerequisites(courseId: string, dto: SetPrerequisitesDto) {
    await this.findOne(courseId);

    const uniqueIds = [...new Set(dto.prerequisiteIds)];
    if (uniqueIds.includes(courseId)) {
      throw new ConflictException('A course cannot be its own prerequisite');
    }

    if (uniqueIds.length) {
      const courses = await this.prisma.course.findMany({
        where: { id: { in: uniqueIds } },
        select: { id: true, title: true },
      });
      const missing = uniqueIds.filter((id) => !courses.some((c) => c.id === id));
      if (missing.length) {
        throw new NotFoundException(`Unknown prerequisite course ID(s): ${missing.join(', ')}`);
      }
    }

    // Simulate the FULL edge set after the replacement.
    const existing = await this.prisma.coursePrerequisite.findMany({
      select: { courseId: true, prerequisiteId: true },
    });
    const finalEdges = [
      ...existing.filter((e) => e.courseId !== courseId),
      ...uniqueIds.map((prerequisiteId) => ({ courseId, prerequisiteId })),
    ];

    const cycle = this.findCycle(finalEdges);
    if (cycle) {
      throw new ConflictException(
        `Setting these prerequisites would create a circular chain: ${cycle.join(' → ')}`,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.coursePrerequisite.deleteMany({ where: { courseId } });
      if (uniqueIds.length) {
        await tx.coursePrerequisite.createMany({
          data: uniqueIds.map((prerequisiteId) => ({ courseId, prerequisiteId })),
        });
      }
    });

    this.logger.log(
      `Prerequisites for course ${courseId} replaced: [${uniqueIds.join(', ') || 'none'}]`,
    );
    return this.getPrerequisites(courseId);
  }

  async removePrerequisite(courseId: string, prerequisiteId: string) {
    const link = await this.prisma.coursePrerequisite.findUnique({
      where: {
        courseId_prerequisiteId: { courseId, prerequisiteId },
      },
    });
    if (!link) {
      throw new NotFoundException(
        `Course ${courseId} has no prerequisite ${prerequisiteId}`,
      );
    }
    await this.prisma.coursePrerequisite.delete({ where: { id: link.id } });
    this.logger.log(`Prerequisite removed: ${prerequisiteId} ↛ ${courseId}`);
    return { message: 'Prerequisite removed successfully' };
  }

  /**
   * Detects a directed cycle in the "course requires prerequisite" graph
   * using an iterative DFS with coloring. Returns the cycle path or null.
   */
  private findCycle(
    edges: Array<{ courseId: string; prerequisiteId: string }>,
  ): string[] | null {
    const adjacency = new Map<string, string[]>();
    for (const e of edges) {
      if (!adjacency.has(e.courseId)) adjacency.set(e.courseId, []);
      adjacency.get(e.courseId)!.push(e.prerequisiteId);
    }

    const WHITE = 0;
    const GRAY = 1;
    const BLACK = 2;
    const color = new Map<string, number>();

    for (const start of adjacency.keys()) {
      if ((color.get(start) ?? WHITE) !== WHITE) continue;

      // stack holds nodes plus their current path index for backtracking
      const stack: Array<{ node: string; pathIndex: number }> = [{ node: start, pathIndex: 0 }];
      const path: string[] = [];

      while (stack.length) {
        const frame = stack[stack.length - 1];
        const neighbors = adjacency.get(frame.node) ?? [];

        if (frame.pathIndex === 0) {
          path.push(frame.node);
          color.set(frame.node, GRAY);
        }

        let advanced = false;
        while (frame.pathIndex < neighbors.length) {
          const next = neighbors[frame.pathIndex];
          frame.pathIndex += 1;
          const nextColor = color.get(next) ?? WHITE;

          if (nextColor === GRAY) {
            const from = path.indexOf(next);
            return [...path.slice(from), next];
          }
          if (nextColor === WHITE) {
            stack.push({ node: next, pathIndex: 0 });
            advanced = true;
            break;
          }
        }

        if (!advanced && frame.pathIndex >= neighbors.length) {
          color.set(frame.node, BLACK);
          path.pop();
          stack.pop();
        }
      }
    }
    return null;
  }
}