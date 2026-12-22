import { Test, TestingModule } from '@nestjs/testing';
import { RecommendationsService } from './recommendations.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CourseStatus } from '@prisma/client';
import { NotFoundException } from '@nestjs/common';

const mockTargetCourse = {
  id: 'course-1',
  category: 'Tailoring',
  status: CourseStatus.ACTIVE,
};

const mockCoEnrolledCourse = {
  id: 'course-2',
  title: 'Advanced Sewing Techniques',
  category: 'Tailoring',
  level: 'Intermediate',
  price: 60,
  avgRating: 4.8,
  totalEnrollments: 120,
  thumbnailUrl: 'http://thumb2.jpg',
  status: CourseStatus.ACTIVE,
};

const mockFallbackCourse = {
  id: 'course-3',
  title: 'Pattern Drafting 101',
  category: 'Tailoring',
  level: 'Beginner',
  price: 40,
  avgRating: 4.5,
  totalEnrollments: 80,
  thumbnailUrl: 'http://thumb3.jpg',
  status: CourseStatus.ACTIVE,
};

const mockPrisma = {
  course: {
    findUnique: jest.fn(),
    findMany: jest.fn(),
  },
  enrollment: {
    findMany: jest.fn(),
  },
  wishlistItem: {
    findMany: jest.fn(),
  },
};

describe('RecommendationsService', () => {
  let service: RecommendationsService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RecommendationsService,
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    service = module.get<RecommendationsService>(RecommendationsService);
    jest.resetAllMocks();
  });

  describe('getRecommendations()', () => {
    it('throws NotFoundException if target course does not exist', async () => {
      mockPrisma.course.findUnique.mockResolvedValue(null);

      await expect(service.getRecommendations('non-existent')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('recommends courses based on co-enrollment patterns and category fallback', async () => {
      mockPrisma.course.findUnique.mockResolvedValue(mockTargetCourse);
      // Student enrollments for course-1
      mockPrisma.enrollment.findMany
        .mockResolvedValueOnce([{ studentId: 'student-1' }]) // target course enrollments
        .mockResolvedValueOnce([
          {
            studentId: 'student-1',
            courseId: 'course-2',
            course: mockCoEnrolledCourse,
          },
        ]); // co-enrollments

      // Category fallback
      mockPrisma.course.findMany.mockResolvedValue([mockFallbackCourse]);

      const recommendations = await service.getRecommendations('course-1', 2);

      expect(recommendations.length).toBe(2);
      expect(recommendations[0].id).toBe('course-2');
      expect(recommendations[0].matchReason).toBe('co_enrollment');
      expect(recommendations[1].id).toBe('course-3');
      expect(recommendations[1].matchReason).toBe('category_fallback');
    });
  });

  describe('getTrendingCourses()', () => {
    it('returns active courses ordered by enrollment popularity with normalized limit', async () => {
      mockPrisma.course.findMany.mockResolvedValue([
        { ...mockCoEnrolledCourse, totalEnrollments: 120 },
        { ...mockFallbackCourse, totalEnrollments: 80 },
      ]);

      const result = await service.getTrendingCourses(50, 'Tailoring');

      expect(mockPrisma.course.findMany).toHaveBeenCalledWith({
        where: { status: CourseStatus.ACTIVE, category: 'Tailoring' },
        orderBy: [
          { totalEnrollments: 'desc' },
          { avgRating: 'desc' },
          { createdAt: 'desc' },
        ],
        take: 20,
      });
      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({ id: 'course-2', matchReason: 'trending', score: 120 });
      expect(result[1]).toMatchObject({ id: 'course-3', matchReason: 'trending', score: 80 });
    });

    it('falls back to default limit when limit is invalid', async () => {
      mockPrisma.course.findMany.mockResolvedValue([]);
      await service.getTrendingCourses(-3);
      expect(mockPrisma.course.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 10 }),
      );
    });
  });

  describe('getPersonalizedRecommendations()', () => {
    it('ranks courses from enrolled and wishlist categories, excluding enrolled courses', async () => {
      mockPrisma.enrollment.findMany
        .mockResolvedValueOnce([
          { courseId: 'course-1', course: { category: 'Tailoring' } },
        ])
        .mockResolvedValueOnce([]);
      mockPrisma.wishlistItem.findMany.mockResolvedValue([
        { courseId: 'course-9', course: { category: 'Baking' } },
      ]);
      mockPrisma.course.findMany.mockResolvedValueOnce([
        {
          id: 'course-2',
          title: 'Advanced Sewing',
          category: 'Tailoring',
          level: 'Intermediate',
          price: 60,
          avgRating: 4.2,
          totalEnrollments: 100,
          thumbnailUrl: null,
        },
        {
          id: 'course-3',
          title: 'Artisan Breads',
          category: 'Baking',
          level: 'Beginner',
          price: 30,
          avgRating: 3.5,
          totalEnrollments: 20,
          thumbnailUrl: null,
        },
      ]);

      const result = await service.getPersonalizedRecommendations('student-1', 2);

      expect(mockPrisma.course.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: CourseStatus.ACTIVE,
            category: { in: expect.arrayContaining(['Tailoring', 'Baking']) },
            id: { notIn: ['course-1'] },
          }),
        }),
      );
      expect(result).toHaveLength(2);
      expect(result[0].id).toBe('course-3');
      expect(result[0].matchReason).toBe('enrolled_category');
      expect(result[1].id).toBe('course-2');
    });

    it('fills sparse personalized results with trending courses excluding enrolled ones', async () => {
      mockPrisma.enrollment.findMany
        .mockResolvedValueOnce([
          { courseId: 'course-1', course: { category: 'Tailoring' } },
        ])
        .mockResolvedValueOnce([]);
      mockPrisma.wishlistItem.findMany.mockResolvedValue([]);
      mockPrisma.course.findMany
        .mockResolvedValueOnce([
          {
            id: 'course-2',
            title: 'Advanced Sewing',
            category: 'Tailoring',
            level: 'Intermediate',
            price: 60,
            avgRating: 4.2,
            totalEnrollments: 100,
            thumbnailUrl: null,
          },
        ])
        .mockResolvedValueOnce([
          {
            id: 'course-5',
            title: 'Trending Pottery',
            category: 'Craft',
            level: 'Beginner',
            price: 20,
            avgRating: 4.8,
            totalEnrollments: 500,
            thumbnailUrl: null,
          },
        ]);

      const result = await service.getPersonalizedRecommendations('student-1', 2);

      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({ id: 'course-2', matchReason: 'enrolled_category' });
      expect(result[1]).toMatchObject({ id: 'course-5', matchReason: 'trending_fallback' });
      expect(mockPrisma.course.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: CourseStatus.ACTIVE,
            id: { notIn: expect.arrayContaining(['course-1', 'course-2']) },
          }),
        }),
      );
    });

    it('returns trending courses for students with no enrollment or wishlist history', async () => {
      mockPrisma.enrollment.findMany.mockResolvedValue([]);
      mockPrisma.wishlistItem.findMany.mockResolvedValue([]);
      mockPrisma.course.findMany.mockResolvedValue([mockCoEnrolledCourse]);

      const result = await service.getPersonalizedRecommendations('student-new', 5);

      expect(result).toEqual([
        expect.objectContaining({ id: 'course-2', matchReason: 'trending_fallback' }),
      ]);
      expect(mockPrisma.course.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { status: CourseStatus.ACTIVE },
        }),
      );
    });

    it('clamps personalized limits to 20', async () => {
      mockPrisma.enrollment.findMany.mockResolvedValue([]);
      mockPrisma.wishlistItem.findMany.mockResolvedValue([]);
      mockPrisma.course.findMany.mockResolvedValue([]);

      await service.getPersonalizedRecommendations('student-1', 999);

      expect(mockPrisma.course.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 20 }),
      );
    });
  });
});
