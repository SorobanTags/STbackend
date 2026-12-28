import { Injectable, NotFoundException, ConflictException } from '@nestjs/common';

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
  userId: string;
  rating: number;
  comment: string;
  createdAt: Date;
}

@Injectable()
export class ReviewsService {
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
