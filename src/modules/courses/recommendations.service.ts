import { Injectable, NotFoundException, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CourseStatus } from '@prisma/client';

export type RecommendationMatchReason =
  | 'co_enrollment'
  | 'category_fallback'
  | 'enrolled_category'
  | 'wishlist_category'
  | 'trending'
  | 'trending_fallback';

export interface RecommendedCourseItem {
  id: string;
  title: string;
  category: string;
  level: string;
  price: any;
  avgRating: number;
  totalEnrollments: number;
  thumbnailUrl?: string | null;
  matchReason: RecommendationMatchReason;
  score?: number;
}

@Injectable()
export class RecommendationsService {
  private readonly logger = new Logger(RecommendationsService.name);
  private readonly defaultLimit = 5;
  private readonly maxLimit = 20;

  constructor(private readonly prisma: PrismaService) {}

  private normalizeLimit(limit: number | undefined, fallback = this.defaultLimit): number {
    const parsed = Number(limit);
    if (!Number.isFinite(parsed) || parsed < 1) return fallback;
    return Math.min(Math.floor(parsed), this.maxLimit);
  }

  private toItem(course: any, matchReason: RecommendationMatchReason, score?: number): RecommendedCourseItem {
    return {
      id: course.id,
      title: course.title,
      category: course.category,
      level: course.level,
      price: course.price,
      avgRating: course.avgRating,
      totalEnrollments: course.totalEnrollments,
      thumbnailUrl: course.thumbnailUrl,
      matchReason,
      ...(score !== undefined ? { score } : {}),
    };
  }

  async getRecommendations(courseId: string, limit: number = 5): Promise<RecommendedCourseItem[]> {
    const targetCourse = await this.prisma.course.findUnique({
      where: { id: courseId },
      select: { id: true, category: true, status: true },
    });

    if (!targetCourse) {
      throw new NotFoundException(`Course with ID ${courseId} not found`);
    }

    const effectiveLimit = this.normalizeLimit(limit, this.defaultLimit);
    const recommendations: RecommendedCourseItem[] = [];
    const addedCourseIds = new Set<string>([targetCourse.id]);

    const studentEnrollments = await this.prisma.enrollment.findMany({
      where: { courseId: targetCourse.id },
      select: { studentId: true },
    });

    const studentIds = studentEnrollments.map((e) => e.studentId);

    if (studentIds.length > 0) {
      const coEnrollments = await this.prisma.enrollment.findMany({
        where: {
          studentId: { in: studentIds },
          courseId: { not: targetCourse.id },
          course: { status: CourseStatus.ACTIVE },
        },
        include: {
          course: true,
        },
      });

      const courseCounts = new Map<string, { course: any; count: number }>();
      coEnrollments.forEach((e) => {
        const cId = e.courseId;
        if (!courseCounts.has(cId)) {
          courseCounts.set(cId, { course: e.course, count: 0 });
        }
        courseCounts.get(cId)!.count += 1;
      });

      const sortedCoEnrollments = Array.from(courseCounts.values()).sort(
        (a, b) => b.count - a.count,
      );

      for (const item of sortedCoEnrollments) {
        if (recommendations.length >= effectiveLimit) break;
        addedCourseIds.add(item.course.id);
        recommendations.push(this.toItem(item.course, 'co_enrollment', item.count));
      }
    }

    if (recommendations.length < effectiveLimit) {
      const needed = effectiveLimit - recommendations.length;
      const fallbackCourses = await this.prisma.course.findMany({
        where: {
          category: targetCourse.category,
          status: CourseStatus.ACTIVE,
          id: { notIn: Array.from(addedCourseIds) },
        },
        orderBy: [{ avgRating: 'desc' }, { totalEnrollments: 'desc' }],
        take: needed,
      });

      for (const course of fallbackCourses) {
        addedCourseIds.add(course.id);
        recommendations.push(this.toItem(course, 'category_fallback'));
      }
    }

    return recommendations;
  }

  async getTrendingCourses(
    limit: number = 10,
    category?: string,
  ): Promise<RecommendedCourseItem[]> {
    return this.fetchTrending(limit, category);
  }

  private async fetchTrending(
    limit: number,
    category?: string,
    excludeIds: string[] = [],
  ): Promise<RecommendedCourseItem[]> {
    const effectiveLimit = this.normalizeLimit(limit, 10);
    const courses = await this.prisma.course.findMany({
      where: {
        status: CourseStatus.ACTIVE,
        ...(category ? { category } : {}),
        ...(excludeIds.length ? { id: { notIn: excludeIds } } : {}),
      },
      orderBy: [
        { totalEnrollments: 'desc' },
        { avgRating: 'desc' },
        { createdAt: 'desc' },
      ],
      take: effectiveLimit,
    });

    return courses.map((course) =>
      this.toItem(course, 'trending', course.totalEnrollments),
    );
  }

  async getPersonalizedRecommendations(
    studentId: string,
    limit: number = 10,
  ): Promise<RecommendedCourseItem[]> {
    const effectiveLimit = this.normalizeLimit(limit, 10);

    const [enrollments, wishlistItems] = await Promise.all([
      this.prisma.enrollment.findMany({
        where: { studentId },
        select: { courseId: true, course: { select: { category: true } } },
      }),
      this.prisma.wishlistItem.findMany({
        where: { studentId },
        select: { courseId: true, course: { select: { category: true } } },
      }),
    ]);

    const enrolledCourseIds = new Set(enrollments.map((e) => e.courseId));
    const wishlistCourseIds = new Set(wishlistItems.map((w) => w.courseId));

    const categoryWeights = new Map<string, number>();
    for (const enrollment of enrollments as any[]) {
      const category = enrollment.course?.category;
      if (category) categoryWeights.set(category, (categoryWeights.get(category) ?? 0) + 1);
    }
    for (const item of wishlistItems as any[]) {
      const category = item.course?.category;
      if (category) categoryWeights.set(category, (categoryWeights.get(category) ?? 0) + 2);
    }

    const added = new Set<string>(enrolledCourseIds);
    const recommendations: RecommendedCourseItem[] = [];

    if (categoryWeights.size > 0) {
      const categories = Array.from(categoryWeights.keys());
      const preferred = await this.prisma.course.findMany({
        where: {
          status: CourseStatus.ACTIVE,
          category: { in: categories },
          id: { notIn: Array.from(enrolledCourseIds) },
        },
        take: effectiveLimit * 2,
      });

      const ranked = preferred
        .filter((course) => !added.has(course.id))
        .map((course) => {
          const categoryWeight = categoryWeights.get(course.category) ?? 0;
          const score =
            categoryWeight * 10 +
            Number(course.avgRating ?? 0) +
            Number(course.totalEnrollments ?? 0) / 100 +
            (wishlistCourseIds.has(course.id) ? 5 : 0);
          const matchReason: RecommendationMatchReason = wishlistCourseIds.has(course.id)
            ? 'wishlist_category'
            : 'enrolled_category';
          return this.toItem(course, matchReason, Number(score.toFixed(4)));
        })
        .sort(
          (a, b) =>
            (b.score ?? 0) - (a.score ?? 0) ||
            b.totalEnrollments - a.totalEnrollments ||
            a.id.localeCompare(b.id),
        )
        .slice(0, effectiveLimit);

      for (const item of ranked) {
        added.add(item.id);
        recommendations.push(item);
      }
    }

    if (recommendations.length < effectiveLimit) {
      const needed = effectiveLimit - recommendations.length;
      const trending = await this.fetchTrending(needed, undefined, Array.from(added));
      for (const item of trending) {
        if (recommendations.length >= effectiveLimit) break;
        if (added.has(item.id)) continue;
        added.add(item.id);
        recommendations.push({ ...item, matchReason: 'trending_fallback' });
      }
    }

    return recommendations;
  }
}
