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

export interface ReviewsRepository {
  findById(id: string): Promise<Review | null>;
  saveReply(reply: ReviewReply): Promise<ReviewReply>;
  findReplyByReviewId(reviewId: string): Promise<ReviewReply | null>;
}

@Injectable()
export class ReviewsService {
  constructor(
    private readonly reviewsRepository: ReviewsRepository,
    private readonly moderationHook: ModerationHook,
  ) {}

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
