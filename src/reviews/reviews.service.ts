import { Injectable, ForbiddenException, NotFoundException, ConflictException } from '@nestjs/common';

export interface Review {
  id: string;
  courseId: string;
  instructorId: string;
  authorId: string;
  rating: number;
  body: string;
  reply?: ReviewReply;
}

export interface ReviewReply {
  id: string;
  reviewId: string;
  instructorId: string;
  body: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: Date;
}

export interface ModerationHook {
  moderateReply(reply: { reviewId: string; instructorId: string; body: string }): Promise<'approved' | 'rejected' | 'pending'>;
}

export interface Enrollment {
  id: string;
  courseId: string;
  studentId: string;
}

export interface ReviewsRepository {
  findById(id: string): Promise<Review | null>;
  saveReply(reply: ReviewReply): Promise<ReviewReply>;
  findReplyByReviewId(reviewId: string): Promise<ReviewReply | null>;
  findEnrollment(courseId: string, studentId: string): Promise<Enrollment | null>;
}

@Injectable()
export class ReviewsService {
  constructor(
    private readonly reviewsRepository: ReviewsRepository,
    private readonly moderationHook: ModerationHook,
  ) {}

  async createReview(input: { courseId: string; authorId: string; rating: number; body: string }): Promise<Review> {
    const enrollment = await this.reviewsRepository.findEnrollment(input.courseId, input.authorId);
    if (!enrollment) {
      throw new ForbiddenException('Only enrolled students may review this course');
    }

    const review: Review = {
      id: `${input.courseId}-${input.authorId}-review`,
      courseId: input.courseId,
      instructorId: '',
      authorId: input.authorId,
      rating: input.rating,
      body: input.body,
    };

    return review;
  }

  async replyToReview(reviewId: string, instructorId: string, body: string): Promise<ReviewReply> {
    const review = await this.reviewsRepository.findById(reviewId);
    if (!review) {
      throw new NotFoundException(`Review ${reviewId} not found`);
    }

    if (review.instructorId !== instructorId) {
      throw new ForbiddenException('Only the instructor who owns the course may reply to this review');
    }

    const existingReply = await this.reviewsRepository.findReplyByReviewId(reviewId);
    if (existingReply) {
      throw new ConflictException('This review already has an instructor reply');
    }

    const status = await this.moderationHook.moderateReply({ reviewId, instructorId, body });

    const reply: ReviewReply = {
      id: `${reviewId}-reply`,
      reviewId,
      instructorId,
      body,
      status,
      createdAt: new Date(),
    };

    return this.reviewsRepository.saveReply(reply);
  }
}
