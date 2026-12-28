import { Body, Controller, Param, Post, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ReviewsService } from './reviews.service';
import { ReplyToReviewDto } from './dto/reply-to-review.dto';

@Controller('reviews')
export class ReviewsController {
  constructor(private readonly reviewsService: ReviewsService) {}

  @Post(':id/reply')
  @UseGuards(AuthGuard('jwt'))
  async replyToReview(
    @Param('id') reviewId: string,
    @Body() dto: ReplyToReviewDto,
    @Req() req: any,
  ) {
    return this.reviewsService.replyToReview(reviewId, req.user, dto);
  }
}
