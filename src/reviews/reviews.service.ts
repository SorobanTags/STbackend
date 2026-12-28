import { Injectable, ForbiddenException, NotFoundException, ConflictException } from '@nestjs/common';

export type ReviewVoteType = 'helpful' | 'unhelpful';

export interface ReviewVote {
  reviewId: string;
  userId: string;
  type: ReviewVoteType;
}

export interface ReviewVoteCounts {
  helpful: number;
  unhelpful: number;
}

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

  private readonly reviews = new Map<string, Review>();
  // Keyed by `${reviewId}:${userId}` to enforce one vote per user per review.
  private readonly votes = new Map<string, ReviewVote>();

  private voteKey(reviewId: string, userId: string): string {
    return `${reviewId}:${userId}`;
  }

  private getReviewOrThrow(reviewId: string): Review {
    const review = this.reviews.get(reviewId);
    if (!review) {
      throw new NotFoundException(`Review ${reviewId} not found`);
    }
    return review;
  }

  vote(reviewId: string, userId: string, type: ReviewVoteType): ReviewVoteCounts {
    this.getReviewOrThrow(reviewId);

    const key = this.voteKey(reviewId, userId);
    if (this.votes.has(key)) {
      throw new ConflictException('User has already voted on this review');
    }

    this.votes.set(key, { reviewId, userId, type });
    return this.getVoteCounts(reviewId);
  }

  getVoteCounts(reviewId: string): ReviewVoteCounts {
    this.getReviewOrThrow(reviewId);

    const counts: ReviewVoteCounts = { helpful: 0, unhelpful: 0 };
    for (const vote of this.votes.values()) {
      if (vote.reviewId !== reviewId) {
        continue;
      }
      if (vote.type === 'helpful') {
        counts.helpful += 1;
      } else {
        counts.unhelpful += 1;
      }
    }
    return counts;
  }

  getUserVote(reviewId: string, userId: string): ReviewVoteType | null {
    this.getReviewOrThrow(reviewId);
    const vote = this.votes.get(this.voteKey(reviewId, userId));
    return vote ? vote.type : null;
  }
}
